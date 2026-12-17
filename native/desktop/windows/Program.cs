using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Automation;
using Microsoft.Win32;

// Private, line-delimited JSON protocol over inherited pipes. No TCP endpoint,
// shell execution, UIAccess, elevation or arbitrary native calls.
static class Program {
    [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x,y; public uint data,flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct Keyboard { public ushort vk,scan; public uint flags,time; public UIntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public Mouse mouse; [FieldOffset(0)] public Keyboard keyboard; }
    [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Union value; }
    [StructLayout(LayoutKind.Sequential)] struct WinPoint { public int x,y; }
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint n, Input[] inputs, int size);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h,int index,StringBuilder info,uint length,out uint needed);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(WinPoint p);
    [DllImport("user32.dll")] static extern bool GetCursorPos(out WinPoint p);
    [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
    [DllImport("wtsapi32.dll")] static extern bool WTSQuerySessionInformation(IntPtr server,int session,int info,out IntPtr buffer,out int bytes);
    [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
    [DllImport("user32.dll")] static extern short VkKeyScan(char c);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h,out uint affinity);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(WinPoint p,uint flags);
    [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor,int type,out uint x,out uint y);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr p,uint access,out IntPtr token);
    [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetTokenInformation(IntPtr t,int c,IntPtr data,int size,out int needed);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);
    [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid,uint index);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int left,top,right,bottom; }
    delegate bool EnumProc(IntPtr h,IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback,IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll",EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h,int index);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder name,int max);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int max);
    [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr h,out uint key,out byte alpha,out uint flags);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attribute,out int value,int size);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,int attribute,out Rect value,int size);
    [DllImport("user32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool SetProp(IntPtr h,string name,IntPtr data);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetProp(IntPtr h,string name);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern IntPtr RemoveProp(IntPtr h,string name);
    const string IdentityProperty="IntentDesktopWindowIdentity";
    static readonly long identityNonce=(long)RandomNumberGenerator.GetInt32(1,int.MaxValue)<<31;
    static readonly object tagLock = new();
    static long identityCounter;
    static readonly HashSet<IntPtr> tagged=new();
    static string? WindowIdentity(IntPtr h,bool assign) {
        lock (tagLock) {
            var value=GetProp(h,IdentityProperty).ToInt64();
            if(value==0 && assign) {
                var token=identityNonce|(++identityCounter & 0x7FFFFFFF);
                if(SetProp(h,IdentityProperty,new IntPtr(token))) { tagged.Add(h); value=token; }
            }
            return value==0 ? null : h.ToInt64()+"."+value.ToString("x");
        }
    }
    static string WindowHandle(IntPtr h) => WindowIdentity(h,true) ?? h.ToInt64()+".unverified";
    static void Untag() {
        lock (tagLock) {
            foreach(var h in tagged) if(IsWindow(h)) RemoveProp(h,IdentityProperty);
            tagged.Clear();
        }
    }
    const string TargetDetail="The target window is not ready for input. Call ws.desktop.focusWindow({ windowId }) if needed, take a new screenshot to confirm the target, then retry.";
    static Mutex? desktopLock;
    static volatile bool owned;
    static bool cleanupFailed;
    static long lastStep;
    static long cancelEpoch;
    static long currentCommandEpoch;
    static long mutationSeq;
    static readonly HashSet<ushort> heldKeys = new();
    static readonly HashSet<string> heldButtons = new();
    static readonly object gate = new();
    static readonly object stdoutLock = new();
    static readonly Dictionary<string, (AutomationElement Element, int Pid)> uiElements = new();
    static int nextElementId = 1;
    static readonly ImageCodecInfo? jpegCodec = ImageCodecInfo.GetImageEncoders().FirstOrDefault(c => c.MimeType == "image/jpeg");
    static readonly TileGridDiffer tileDiffer = new();
    static CancellationTokenSource? streamCts;
    static Task? streamTask;
    sealed class Refusal(string code,string detail,string execution="not_started",string? reason=null) : Exception(detail) { public string Code=code; public string Execution=execution; public string? Reason=reason; }
    static Refusal Unsupported(string detail) => new("desktop-unsupported-operation",detail);
    static void NoteMutation() => Interlocked.Increment(ref mutationSeq);
    static void WriteStdout(object payload) {
        lock (stdoutLock) { Console.WriteLine(JsonSerializer.Serialize(payload)); }
    }

    static void Main() {
        var commands = new BlockingCollection<(string Line, long Epoch)>();
        // Out-of-band reader processes `cancel` immediately so compound ops stop in <1 ms.
        var reader = Task.Run(() => {
            try {
                while (true) {
                    var line = Console.ReadLine();
                    if (line is null) { Interlocked.Increment(ref cancelEpoch); break; }
                    if (line.Contains("\"cancel\"", StringComparison.Ordinal)) {
                        try {
                            using var doc = JsonDocument.Parse(line);
                            if (doc.RootElement.TryGetProperty("operation", out var op) && op.GetString() == "cancel") {
                                Interlocked.Increment(ref cancelEpoch);
                                continue;
                            }
                        } catch { }
                    }
                    commands.Add((line, Interlocked.Read(ref cancelEpoch)));
                }
            } finally {
                commands.CompleteAdding();
            }
        });
        try {
            while (!commands.IsCompleted) {
                if (!commands.TryTake(out var item, 250)) {
                    lock(gate) { if(owned && Environment.TickCount64-lastStep>=15000) Release(); }
                    continue;
                }
                long id=0;
                try {
                    using var doc=JsonDocument.Parse(item.Line); var p=doc.RootElement; id=p.GetProperty("id").GetInt64();
                    object result; lock(gate) { currentCommandEpoch = item.Epoch; result=Run(p); }
                    WriteStdout(new { id,result });
                } catch(Exception ex) {
                    var e=ex as Refusal ?? new Refusal("desktop-execution-failed","The native Windows operation failed","unknown");
                    lock(gate) { ReleaseInput(); }
                    var error=new Dictionary<string,object>{["code"]=e.Code,["detail"]=e.Message,["execution"]=e.Execution};
                    if(e.Reason is not null) error["reason"]=e.Reason;
                    WriteStdout(new { id,error });
                }
            }
        } finally { lock(gate) { Release(); } try { reader.Wait(200); } catch { } }
    }
    static void CheckNotCancelled(bool executed=false) {
        if (Interlocked.Read(ref cancelEpoch) != currentCommandEpoch) throw new Refusal("desktop-not-active","Desktop action was cancelled",executed?"partial":"not_started");
    }
    static void CheckTargetPid(int? targetPid, bool executed) {
        if (targetPid is null) return;
        var fg = GetForegroundWindow(); uint pid = 0;
        if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out pid);
        if ((int)pid != targetPid.Value)
            throw new Refusal("desktop-target-mismatch", TargetDetail, executed?"partial":"not_started", "not_frontmost");
    }
    static void Ready() {
        if(!WTSQuerySessionInformation(IntPtr.Zero,-1,8,out var state,out _)) { Release(); throw Unsupported("Cannot verify the interactive Windows session"); }
        try { if(Marshal.ReadInt32(state)!=0) { Release(); throw Unsupported("The Windows session is disconnected or locked"); } }
        finally { WTSFreeMemory(state); }
        var desktop=OpenInputDesktop(0,false,1);
        if(desktop==IntPtr.Zero) { Release(); throw Unsupported("Windows is locked or using a secure desktop"); }
        try { var name=new StringBuilder(256); if(!GetUserObjectInformation(desktop,2,name,512,out _) || name.ToString()!="Default") { Release(); throw Unsupported("Secure and non-default desktops are unsupported"); } }
        finally { CloseDesktop(desktop); }
        if(!Environment.UserInteractive) throw Unsupported("An interactive Windows session is required");
        if(!owned) throw new Refusal("desktop-not-active","The desktop lock is not held");
        if(Environment.TickCount64-lastStep>=15000) { Release(); throw new Refusal("desktop-not-active","Native desktop lease expired"); }
        lastStep=Environment.TickCount64;
    }
    static int Integrity(uint pid) {
        var process=OpenProcess(0x1000,false,pid);
        if(process==IntPtr.Zero) throw Unsupported("Cannot inspect target process permissions");
        IntPtr token=IntPtr.Zero, data=IntPtr.Zero;
        try {
            if(!OpenProcessToken(process,8,out token)) throw Unsupported("Cannot inspect target process permissions");
            GetTokenInformation(token,25,IntPtr.Zero,0,out int length); data=Marshal.AllocHGlobal(length);
            if(!GetTokenInformation(token,25,data,length,out _)) throw Unsupported("Cannot inspect target integrity");
            var sid=Marshal.ReadIntPtr(data); var count=Marshal.ReadByte(GetSidSubAuthorityCount(sid));
            return Marshal.ReadInt32(GetSidSubAuthority(sid,(uint)(count-1)));
        } finally { if(data!=IntPtr.Zero) Marshal.FreeHGlobal(data); if(token!=IntPtr.Zero) CloseHandle(token); CloseHandle(process); }
    }
    static void Target(IntPtr window) {
        if(window==IntPtr.Zero) throw Unsupported("No interactive target window");
        GetWindowThreadProcessId(window,out uint pid);
        if(Integrity(pid)>Integrity((uint)Environment.ProcessId)) throw new Refusal("desktop-os-permission-required","Elevated windows cannot be controlled by Intent");
    }
    static void Send(Input input,bool cleanup=false) {
        if(!cleanup) Ready();
        if(SendInput(1,new[]{input},Marshal.SizeOf<Input>())!=1) {
            if(cleanup) cleanupFailed=true;
            else throw new Refusal("desktop-os-permission-required","Windows rejected native input (possibly a protected or elevated target)","unknown");
        }
    }
    static void SendBatch(Input[] inputs) {
        if(inputs.Length==0) return;
        Ready();
        if(SendInput((uint)inputs.Length,inputs,Marshal.SizeOf<Input>())!=(uint)inputs.Length)
            throw new Refusal("desktop-os-permission-required","Windows rejected native input (possibly a protected or elevated target)","unknown");
    }
    static void MouseEvent(uint flags,uint data=0,bool cleanup=false) => Send(new Input {type=0,value=new Union {mouse=new Mouse {flags=flags,data=data}}},cleanup);
    static void Key(ushort key,bool down,bool cleanup=false) {
        uint extended=key is 0x21 or 0x22 or 0x23 or 0x24 or 0x25 or 0x26 or 0x27 or 0x28 or 0x2D or 0x2E or 0x5B ? 1u : 0u;
        Send(new Input {type=1,value=new Union {keyboard=new Keyboard {vk=key,flags=(down?0u:2u)|extended}}},cleanup);
        if(down) heldKeys.Add(key); else heldKeys.Remove(key);
    }
    static ushort Mapping(string key) {
        var named=new Dictionary<string,ushort>{{"Shift",0x10},{"Control",0x11},{"Alt",0x12},{"Meta",0x5B},{"Enter",13},{"Tab",9},{"Escape",27},{"Backspace",8},{"Delete",46},{"Insert",45},{"Home",36},{"End",35},{"PageUp",33},{"PageDown",34},{"ArrowUp",38},{"ArrowDown",40},{"ArrowLeft",37},{"ArrowRight",39},{"Space",32}};
        if(named.TryGetValue(key,out var value)) return value;
        if(key.StartsWith('F') && int.TryParse(key[1..],out int f) && f>=1 && f<=24) return (ushort)(111+f);
        if(key.Length==1) { short v=VkKeyScan(key[0]); if(v!=-1 && (v>>8)==0) return (ushort)(v&255); }
        throw Unsupported("This key has no unambiguous mapping in the active keyboard layout; use type for text");
    }
    static object[] Layout() => System.Windows.Forms.Screen.AllScreens.OrderBy(s=>s.DeviceName,StringComparer.Ordinal).Select(s => {
        var r=s.Bounds; var monitor=MonitorFromPoint(new WinPoint{x=r.X,y=r.Y},2);
        if(GetDpiForMonitor(monitor,0,out uint dpi,out _)!=0) throw Unsupported("Monitor scaling could not be read");
        return (object)new {displayId=s.DeviceName,width=r.Width,height=r.Height,originX=r.X,originY=r.Y,scaleFactor=dpi/96.0};
    }).ToArray();
    static void CheckLayout(JsonElement p) {
        if(p.TryGetProperty("layout",out var expected) && !System.Text.Json.Nodes.JsonNode.DeepEquals(
            System.Text.Json.Nodes.JsonNode.Parse(JsonSerializer.Serialize(Layout())),
            System.Text.Json.Nodes.JsonNode.Parse(expected.GetRawText())))
            throw new Refusal("desktop-stale-layout","Display topology changed");
    }
    static readonly HashSet<string> shellClasses=new(StringComparer.Ordinal){"Progman","WorkerW","Shell_TrayWnd","Shell_SecondaryTrayWnd"};
    static HashSet<long> Exclusions(JsonElement p) =>
        p.TryGetProperty("excludedWindows",out var e) ? e.EnumerateArray().Select(x=>long.TryParse(x.GetString(),out var v)?v:0).ToHashSet() : new();
    static bool Eligible(IntPtr h,HashSet<long> excluded,out Rect frame) {
        frame=default;
        if(excluded.Contains(h.ToInt64()) || !IsWindowVisible(h) || IsIconic(h)) return false;
        if(DwmGetWindowAttribute(h,14,out int cloaked,4)==0 && cloaked!=0) return false;
        long ex=GetWindowLongPtr(h,-20).ToInt64();
        if((ex&0x80)!=0 || (ex&0x08000000)!=0) return false;
        var name=new StringBuilder(256); GetClassName(h,name,name.Capacity);
        if(shellClasses.Contains(name.ToString())) return false;
        if((ex&0x80000)!=0 && GetLayeredWindowAttributes(h,out _,out byte alpha,out uint flags) && (flags&2)!=0 && alpha==0) return false;
        if(DwmGetWindowAttribute(h,9,out frame,Marshal.SizeOf<Rect>())!=0) return false;
        return frame.right>frame.left && frame.bottom>frame.top;
    }
    static List<IntPtr> TopLevelWindows() {
        var list=new List<IntPtr>();
        if(!EnumWindows((h,_)=>{ list.Add(h); return true; },IntPtr.Zero)) throw new Refusal("desktop-execution-failed","Window enumeration failed");
        return list;
    }
    static string AppName(uint pid,Dictionary<uint,string> cache) {
        if(cache.TryGetValue(pid,out var cached)) return cached;
        var name="Unknown application";
        try {
            using var process=Process.GetProcessById((int)pid);
            try { var description=process.MainModule?.FileVersionInfo.FileDescription; name=string.IsNullOrWhiteSpace(description)?process.ProcessName:description; }
            catch { name=process.ProcessName; }
        } catch { }
        return cache[pid]=string.IsNullOrWhiteSpace(name)?"Unknown application":name;
    }
    static object WindowState(JsonElement p) {
        var excluded=Exclusions(p);
        int ox=0,oy=0;
        if(p.TryGetProperty("display",out var selected)) {
            var current=Layout().Select(d=>JsonSerializer.SerializeToElement(d)).SingleOrDefault(d=>d.GetProperty("displayId").GetString()==selected.GetProperty("displayId").GetString());
            if(current.ValueKind==JsonValueKind.Undefined || !System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(current.GetRawText()),System.Text.Json.Nodes.JsonNode.Parse(selected.GetRawText())))
                throw new Refusal("desktop-stale-layout","Display geometry changed");
            ox=current.GetProperty("originX").GetInt32(); oy=current.GetProperty("originY").GetInt32();
        }
        var names=new Dictionary<uint,string>();
        var windows=new List<Dictionary<string,object>>();
        foreach(var h in TopLevelWindows()) {
            if(!Eligible(h,excluded,out var r)) continue;
            GetWindowThreadProcessId(h,out uint pid);
            if(pid==0) continue;
            var entry=new Dictionary<string,object>{["handle"]=WindowHandle(h),["pid"]=(int)pid,["appName"]=AppName(pid,names),
                ["x"]=r.left-ox,["y"]=r.top-oy,["width"]=r.right-r.left,["height"]=r.bottom-r.top};
            int length=GetWindowTextLength(h);
            if(length>0) { var text=new StringBuilder(length+1); GetWindowText(h,text,text.Capacity); if(text.Length>0) entry["title"]=text.ToString(); }
            windows.Add(entry);
        }
        var result=new Dictionary<string,object>{["windows"]=windows};
        var foreground=GetForegroundWindow();
        if(foreground!=IntPtr.Zero) {
            GetWindowThreadProcessId(foreground,out uint pid);
            if(pid!=0) result["frontmost"]=new Dictionary<string,object>{["appName"]=AppName(pid,names),["pid"]=(int)pid,["focusedHandle"]=WindowHandle(foreground)};
        }
        return result;
    }
    static void FocusWindow(JsonElement p) {
        var handle=p.GetProperty("handle").GetString() ?? "";
        var h=new IntPtr(long.TryParse(handle.Split('.')[0],out var v)?v:0);
        uint pid=(uint)p.GetProperty("pid").GetInt32(), owner=0;
        if(h!=IntPtr.Zero && IsWindow(h)) GetWindowThreadProcessId(h,out owner);
        if(owner==0 || owner!=pid || WindowIdentity(h,false)!=handle || !Eligible(h,Exclusions(p),out _)) throw new Refusal("desktop-target-mismatch",TargetDetail,"not_started","window_unavailable");
        SetForegroundWindow(h); BringWindowToTop(h);
        for(int i=0;i<40 && GetForegroundWindow()!=h;i++) { CheckNotCancelled(true); Thread.Sleep(25); }
    }
    static void MoveTo(JsonElement d, double xCoord, double yCoord) {
        var screen=System.Windows.Forms.Screen.AllScreens.SingleOrDefault(s=>s.DeviceName==d.GetProperty("displayId").GetString()) ?? throw new Refusal("desktop-stale-layout","Display disconnected");
        var r=screen.Bounds;
        if(r.Width!=d.GetProperty("width").GetInt32()||r.Height!=d.GetProperty("height").GetInt32()||r.X!=d.GetProperty("originX").GetInt32()||r.Y!=d.GetProperty("originY").GetInt32()) throw new Refusal("desktop-stale-layout","Display geometry changed");
        int x=r.X+(int)Math.Round(xCoord),y=r.Y+(int)Math.Round(yCoord);
        if(!r.Contains(x,y)) throw Unsupported("Pointer is outside display");
        Target(WindowFromPoint(new WinPoint{x=x,y=y}));
        int vx=GetSystemMetrics(76),vy=GetSystemMetrics(77),vw=GetSystemMetrics(78),vh=GetSystemMetrics(79);
        Send(new Input {type=0,value=new Union {mouse=new Mouse {x=(int)Math.Round((x-vx)*65535.0/(vw-1)),y=(int)Math.Round((y-vy)*65535.0/(vh-1)),flags=0xC001}}});
    }
    static ulong StrideHashBitmap(Bitmap bmp) {
        var data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try {
            int total = Math.Abs(data.Stride) * bmp.Height;
            int step = Math.Max(4, total / 1024);
            ulong hash = 14695981039346656037UL;
            for (int i = 0; i + 4 <= total; i += step) {
                uint v = unchecked((uint)Marshal.ReadInt32(data.Scan0, i));
                hash ^= v;
                hash *= 1099511628211UL;
            }
            return hash;
        } finally {
            bmp.UnlockBits(data);
        }
    }
    static Bitmap CaptureScreenBitmap(int x, int y, int w, int h) {
        var bitmap = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        using var graphics = Graphics.FromImage(bitmap);
        graphics.CopyFromScreen(x, y, 0, 0, new System.Drawing.Size(w, h), CopyPixelOperation.SourceCopy);
        return bitmap;
    }
    static Bitmap DownscaleBitmap(Bitmap src, int maxEdge) {
        int longest = Math.Max(src.Width, src.Height);
        if (maxEdge <= 0 || longest <= maxEdge) return src;
        double ratio = (double)maxEdge / longest;
        int nw = Math.Max(1, (int)Math.Round(src.Width * ratio));
        int nh = Math.Max(1, (int)Math.Round(src.Height * ratio));
        var dst = new Bitmap(nw, nh, PixelFormat.Format32bppArgb);
        using var g = Graphics.FromImage(dst);
        g.InterpolationMode = InterpolationMode.HighQualityBilinear;
        g.DrawImage(src, 0, 0, nw, nh);
        return dst;
    }
    static (byte[] Bytes, string MimeType) EncodeBitmap(Bitmap bmp, string format, int quality) {
        using var stream = new MemoryStream();
        if (format == "jpeg" && jpegCodec is not null) {
            using var encParams = new EncoderParameters(1);
            encParams.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Math.Clamp(quality, 1, 100));
            bmp.Save(stream, jpegCodec, encParams);
            return (stream.ToArray(), "image/jpeg");
        }
        bmp.Save(stream, ImageFormat.Png);
        return (stream.ToArray(), "image/png");
    }
    static readonly HashSet<ControlType> interactiveControls = new() {
        ControlType.Button, ControlType.CheckBox, ControlType.ComboBox, ControlType.Edit,
        ControlType.Hyperlink, ControlType.ListItem, ControlType.MenuItem, ControlType.RadioButton,
        ControlType.Slider, ControlType.TabItem, ControlType.TreeItem, ControlType.Text, ControlType.DataItem,
    };
    static object BuildUiTree(JsonElement p) {
        var excluded = Exclusions(p);
        int maxDepth = p.TryGetProperty("maxDepth", out var md) ? Math.Clamp(md.GetInt32(), 1, 20) : 6;
        int maxNodes = p.TryGetProperty("maxNodes", out var mn) ? Math.Clamp(mn.GetInt32(), 1, 500) : 120;
        bool interactiveOnly = !p.TryGetProperty("interactiveOnly", out var io) || io.GetBoolean();
        string? query = p.TryGetProperty("query", out var q) ? q.GetString()?.Trim().ToLowerInvariant() : null;
        IntPtr hwnd;
        uint pid;
        if (p.TryGetProperty("handle", out var hProp) && p.TryGetProperty("pid", out var pidProp)) {
            var hStr = hProp.GetString() ?? "";
            hwnd = new IntPtr(long.TryParse(hStr.Split('.')[0], out var v) ? v : 0);
            pid = (uint)pidProp.GetInt32();
            if (hwnd == IntPtr.Zero || !IsWindow(hwnd) || WindowIdentity(hwnd, false) != hStr || !Eligible(hwnd, excluded, out _))
                throw new Refusal("desktop-target-mismatch", TargetDetail, "not_started", "window_unavailable");
        } else {
            hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero || !Eligible(hwnd, excluded, out _))
                throw new Refusal("desktop-target-mismatch", TargetDetail, "not_started", "window_unavailable");
            GetWindowThreadProcessId(hwnd, out pid);
        }
        int ox = 0, oy = 0;
        if (p.TryGetProperty("display", out var dProp)) {
            ox = dProp.GetProperty("originX").GetInt32();
            oy = dProp.GetProperty("originY").GetInt32();
        }
        var root = AutomationElement.FromHandle(hwnd) ?? throw new Refusal("desktop-target-mismatch", TargetDetail, "not_started", "window_unavailable");
        uiElements.Clear();
        var nodes = new List<Dictionary<string, object>>();
        var queue = new Queue<(AutomationElement El, int Depth)>();
        queue.Enqueue((root, 0));
        var sw = Stopwatch.StartNew();
        int visited = 0;
        int maxVisited = Math.Max(600, maxNodes * 8);
        while (queue.Count > 0 && nodes.Count < maxNodes && visited < maxVisited && sw.ElapsedMilliseconds < 450) {
            var (el, depth) = queue.Dequeue();
            visited++;
            try {
                var cur = el.Current;
                if (cur.IsOffscreen) continue;
                var role = cur.ControlType.ProgrammaticName.Replace("ControlType.", "");
                var name = cur.Name?.Trim();
                string? val = null;
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out var vpObj) && vpObj is ValuePattern vp) {
                    val = vp.Current.Value;
                    if (val is not null && val.Length > 200) val = val[..200];
                }
                bool isInteractive = interactiveControls.Contains(cur.ControlType);
                bool hasText = !string.IsNullOrEmpty(name) || !string.IsNullOrEmpty(val);
                bool matchesQuery = string.IsNullOrEmpty(query)
                    || (name?.ToLowerInvariant().Contains(query) == true)
                    || (val?.ToLowerInvariant().Contains(query) == true)
                    || role.ToLowerInvariant().Contains(query);
                if (depth > 0 && (!interactiveOnly || (isInteractive && hasText)) && matchesQuery) {
                    var eid = $"el-{nextElementId++}";
                    uiElements[eid] = (el, (int)pid);
                    var node = new Dictionary<string, object> {
                        ["elementId"] = eid,
                        ["role"] = role,
                        ["enabled"] = cur.IsEnabled,
                        ["depth"] = depth,
                    };
                    if (!string.IsNullOrEmpty(name)) node["title"] = name.Length > 200 ? name[..200] : name;
                    if (!string.IsNullOrEmpty(val)) node["value"] = val;
                    if (cur.HasKeyboardFocus) node["focused"] = true;
                    var rect = cur.BoundingRectangle;
                    if (!rect.IsEmpty && double.IsFinite(rect.X) && rect.Width > 0 && rect.Height > 0) {
                        node["bounds"] = new Dictionary<string, int> {
                            ["x"] = (int)Math.Round(rect.X) - ox,
                            ["y"] = (int)Math.Round(rect.Y) - oy,
                            ["width"] = Math.Max(1, (int)Math.Round(rect.Width)),
                            ["height"] = Math.Max(1, (int)Math.Round(rect.Height)),
                        };
                    }
                    nodes.Add(node);
                }
                if (depth < maxDepth) {
                    var child = TreeWalker.ControlViewWalker.GetFirstChild(el);
                    while (child is not null && visited + queue.Count < maxVisited) {
                        queue.Enqueue((child, depth + 1));
                        child = TreeWalker.ControlViewWalker.GetNextSibling(child);
                    }
                }
            } catch { }
        }
        var names = new Dictionary<uint, string>();
        var res = new Dictionary<string, object> {
            ["handle"] = WindowHandle(hwnd),
            ["pid"] = (int)pid,
            ["appName"] = AppName(pid, names),
            ["nodes"] = nodes,
            ["truncated"] = queue.Count > 0,
        };
        int len = GetWindowTextLength(hwnd);
        if (len > 0) { var sb = new StringBuilder(len + 1); GetWindowText(hwnd, sb, sb.Capacity); if (sb.Length > 0) res["title"] = sb.ToString(); }
        return res;
    }
    sealed class TileGridDiffer {
        const int DefaultTileSize = 32;
        const double AreaThreshold = 0.55;
        const int MaxHistory = 8;
        public sealed record StreamCandidate(string FrameId, string DisplayId, int Width, int Height, int TileSize, int Cols, int Rows, ulong[] Hashes, Rectangle? ChangedRect, double ChangedRatio);
        sealed record Entry(string FrameId, string DisplayId, int Width, int Height, int TileSize, int Cols, int Rows, ulong[] Hashes);
        readonly object diffLock = new();
        readonly List<Entry> captureHistory = new();
        readonly List<Entry> streamHistory = new();
        long nextSeq;

        public void Clear() {
            lock (diffLock) { captureHistory.Clear(); streamHistory.Clear(); }
        }

        public static (int Cols, int Rows, ulong[] Hashes) HashTiles(Bitmap bmp, int tileSize = DefaultTileSize) {
            int w = bmp.Width, h = bmp.Height;
            if (w <= 0 || h <= 0) return (0, 0, Array.Empty<ulong>());
            int ts = Math.Max(8, tileSize);
            int cols = (w + ts - 1) / ts;
            int rows = (h + ts - 1) / ts;
            var hashes = new ulong[cols * rows];
            var data = bmp.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try {
                int stride = Math.Abs(data.Stride);
                int totalBytes = stride * h;
                var buffer = new byte[totalBytes];
                Marshal.Copy(data.Scan0, buffer, 0, totalBytes);
                for (int ty = 0; ty < rows; ty++) {
                    int y0 = ty * ts;
                    int y1 = Math.Min(h, y0 + ts);
                    for (int tx = 0; tx < cols; tx++) {
                        int x0 = tx * ts;
                        int x1 = Math.Min(w, x0 + ts);
                        ulong hash = 14695981039346656037UL;
                        for (int y = y0; y < y1; y += 2) {
                            int rowOff = y * stride;
                            for (int x = x0; x < x1; x += 4) {
                                int off = rowOff + x * 4;
                                ulong px = (ulong)buffer[off]
                                    | ((ulong)buffer[off + 1] << 8)
                                    | ((ulong)buffer[off + 2] << 16)
                                    | ((ulong)buffer[off + 3] << 24);
                                hash ^= px;
                                hash *= 1099511628211UL;
                            }
                        }
                        hashes[ty * cols + tx] = hash;
                    }
                }
            } finally {
                bmp.UnlockBits(data);
            }
            return (cols, rows, hashes);
        }

        static bool HashesEqual(ulong[] a, ulong[] b) {
            if (a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
            return true;
        }

        string RecordCaptureLocked(string displayId, int width, int height, int cols, int rows, ulong[] hashes) {
            if (captureHistory.Count > 0) {
                var last = captureHistory[^1];
                if (last.DisplayId == displayId && last.Width == width && last.Height == height &&
                    last.Cols == cols && last.Rows == rows && HashesEqual(last.Hashes, hashes)) {
                    return last.FrameId;
                }
            }
            nextSeq++;
            var fid = $"f-{nextSeq}";
            captureHistory.Add(new Entry(fid, displayId, width, height, DefaultTileSize, cols, rows, hashes));
            if (captureHistory.Count > MaxHistory) captureHistory.RemoveRange(0, captureHistory.Count - MaxHistory);
            return fid;
        }

        static (bool Changed, Rectangle? Rect, double Ratio) ComputeDiff(Entry baseEntry, int width, int height, int cols, int rows, ulong[] hashes) {
            int minTx = cols, maxTx = -1, minTy = rows, maxTy = -1, changed = 0;
            for (int ty = 0; ty < rows; ty++) {
                int rowOff = ty * cols;
                for (int tx = 0; tx < cols; tx++) {
                    if (hashes[rowOff + tx] != baseEntry.Hashes[rowOff + tx]) {
                        changed++;
                        if (tx < minTx) minTx = tx;
                        if (tx > maxTx) maxTx = tx;
                        if (ty < minTy) minTy = ty;
                        if (ty > maxTy) maxTy = ty;
                    }
                }
            }
            if (changed == 0) return (false, null, 0.0);
            int ts = baseEntry.TileSize;
            int rx = Math.Max(0, (minTx - 1) * ts);
            int ry = Math.Max(0, (minTy - 1) * ts);
            int rx2 = Math.Min(width, (maxTx + 2) * ts);
            int ry2 = Math.Min(height, (maxTy + 2) * ts);
            var rect = new Rectangle(rx, ry, Math.Max(1, rx2 - rx), Math.Max(1, ry2 - ry));
            double ratio = Math.Min(1.0, (double)(rect.Width * rect.Height) / Math.Max(1, width * height));
            return (true, rect, ratio);
        }

        public (string Kind, string FrameId, string? DiffOf, string? Fallback, Rectangle? Rect, double? Ratio) RecordAndDiff(
            string displayId, int width, int height, int cols, int rows, ulong[] hashes, string? diffFrom, string diffMode) {
            lock (diffLock) {
                Entry? resolvedBase = null;
                if (!string.IsNullOrEmpty(diffFrom)) {
                    if (diffFrom == "latest") {
                        for (int i = captureHistory.Count - 1; i >= 0; i--) {
                            if (captureHistory[i].DisplayId == displayId) { resolvedBase = captureHistory[i]; break; }
                        }
                    } else {
                        for (int i = captureHistory.Count - 1; i >= 0; i--) {
                            if (captureHistory[i].FrameId == diffFrom) { resolvedBase = captureHistory[i]; break; }
                        }
                        if (resolvedBase is null) {
                            for (int i = streamHistory.Count - 1; i >= 0; i--) {
                                if (streamHistory[i].FrameId == diffFrom) { resolvedBase = streamHistory[i]; break; }
                            }
                        }
                    }
                }
                string fid = RecordCaptureLocked(displayId, width, height, cols, rows, hashes);
                if (string.IsNullOrEmpty(diffFrom)) return ("full", fid, null, null, null, null);
                if (resolvedBase is null || resolvedBase.DisplayId != displayId ||
                    resolvedBase.Width != width || resolvedBase.Height != height ||
                    resolvedBase.Cols != cols || resolvedBase.Rows != rows ||
                    resolvedBase.Hashes.Length != hashes.Length) {
                    return ("fallback", fid, diffFrom == "latest" ? null : diffFrom, "stale_base", null, null);
                }
                var (changed, rect, ratio) = ComputeDiff(resolvedBase, width, height, cols, rows, hashes);
                if (!changed) return ("unchanged", resolvedBase.FrameId, resolvedBase.FrameId, null, null, 0.0);
                if (rect is null) return ("fallback", fid, resolvedBase.FrameId, "full", null, ratio);
                if (diffMode == "skip") return ("fallback", fid, resolvedBase.FrameId, "full", rect, ratio);
                if (ratio >= AreaThreshold) return ("fallback", fid, resolvedBase.FrameId, "area_threshold", rect, ratio);
                return ("cropped", fid, resolvedBase.FrameId, null, rect, ratio);
            }
        }

        public StreamCandidate? PrepareStreamCandidate(
            string displayId, int width, int height, int cols, int rows, ulong[] hashes) {
            lock (diffLock) {
                Entry? prev = null;
                for (int i = streamHistory.Count - 1; i >= 0; i--) {
                    if (streamHistory[i].DisplayId == displayId) { prev = streamHistory[i]; break; }
                }
                if (prev is not null && prev.Width == width && prev.Height == height &&
                    prev.Cols == cols && prev.Rows == rows && prev.Hashes.Length == hashes.Length) {
                    var (changed, rect, ratio) = ComputeDiff(prev, width, height, cols, rows, hashes);
                    if (!changed) return null;
                    nextSeq++;
                    return new StreamCandidate($"f-{nextSeq}", displayId, width, height, DefaultTileSize, cols, rows, hashes, rect, ratio);
                }
                nextSeq++;
                return new StreamCandidate($"f-{nextSeq}", displayId, width, height, DefaultTileSize, cols, rows, hashes, null, 1.0);
            }
        }

        public void CommitStreamCandidate(StreamCandidate candidate) {
            lock (diffLock) {
                streamHistory.Add(new Entry(candidate.FrameId, candidate.DisplayId, candidate.Width, candidate.Height, candidate.TileSize, candidate.Cols, candidate.Rows, candidate.Hashes));
                if (streamHistory.Count > MaxHistory) streamHistory.RemoveRange(0, streamHistory.Count - MaxHistory);
            }
        }
    }

    static Dictionary<string, object> SnapshotWindowsForDisplay(HashSet<long> excluded, int ox, int oy) {
        var names = new Dictionary<uint, string>();
        var windows = new List<Dictionary<string, object>>();
        foreach (var h in TopLevelWindows()) {
            if (!Eligible(h, excluded, out var r)) continue;
            GetWindowThreadProcessId(h, out uint pid);
            if (pid == 0) continue;
            var entry = new Dictionary<string, object> {
                ["handle"] = WindowHandle(h), ["pid"] = (int)pid, ["appName"] = AppName(pid, names),
                ["x"] = r.left - ox, ["y"] = r.top - oy, ["width"] = r.right - r.left, ["height"] = r.bottom - r.top,
            };
            int length = GetWindowTextLength(h);
            if (length > 0) { var text = new StringBuilder(length + 1); GetWindowText(h, text, text.Capacity); if (text.Length > 0) entry["title"] = text.ToString(); }
            windows.Add(entry);
        }
        var result = new Dictionary<string, object> { ["windows"] = windows };
        var foreground = GetForegroundWindow();
        if (foreground != IntPtr.Zero) {
            GetWindowThreadProcessId(foreground, out uint pid);
            if (pid != 0) result["frontmost"] = new Dictionary<string, object> { ["appName"] = AppName(pid, names), ["pid"] = (int)pid, ["focusedHandle"] = WindowHandle(foreground) };
        }
        return result;
    }

    static void StopStream() {
        var cts = Interlocked.Exchange(ref streamCts, null);
        var task = Interlocked.Exchange(ref streamTask, null);
        if (cts is not null) {
            try { cts.Cancel(); } catch { }
        }
        if (task is not null) {
            try { task.Wait(500); } catch { }
        }
        if (cts is not null) {
            try { cts.Dispose(); } catch { }
        }
    }

    static void StartStream(JsonElement p) {
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041)) throw Unsupported("Capture exclusion requires Windows 10 version 2004 or newer");
        var excluded = p.GetProperty("excludedWindows").EnumerateArray().Select(e => new IntPtr(long.Parse(e.GetString()!))).ToArray();
        if (excluded.Length == 0 || excluded.Any(h => !GetWindowDisplayAffinity(h, out var affinity) || affinity != 0x11))
            throw Unsupported("The desktop indicator cannot be excluded from capture");
        var selected = p.GetProperty("display");
        var selectedId = selected.GetProperty("displayId").GetString() ?? "";
        var current = Layout().Select(d => JsonSerializer.SerializeToElement(d)).SingleOrDefault(d => d.GetProperty("displayId").GetString() == selectedId);
        if (current.ValueKind == JsonValueKind.Undefined) throw new Refusal("desktop-display-unavailable", "The selected display is unavailable");
        if (!System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(current.GetRawText()), System.Text.Json.Nodes.JsonNode.Parse(selected.GetRawText())))
            throw new Refusal("desktop-stale-layout", "Display geometry changed");
        int ox = current.GetProperty("originX").GetInt32(), oy = current.GetProperty("originY").GetInt32();
        int w = current.GetProperty("width").GetInt32(), h = current.GetProperty("height").GetInt32();
        double scale = current.GetProperty("scaleFactor").GetDouble();
        int maxEdge = Math.Clamp(p.TryGetProperty("maxEdge", out var mp) ? mp.GetInt32() : 1280, 320, 4096);
        int quality = Math.Clamp(p.TryGetProperty("quality", out var qp) ? qp.GetInt32() : 78, 30, 95);
        int fps = Math.Clamp(p.TryGetProperty("fps", out var fp) ? fp.GetInt32() : 3, 1, 5);
        int intervalMs = Math.Max(200, 1000 / fps);
        var excludedSet = excluded.Select(x => x.ToInt64()).ToHashSet();

        StopStream();
        var cts = new CancellationTokenSource();
        streamCts = cts;
        var token = cts.Token;
        streamTask = Task.Run(() => {
            while (!token.IsCancellationRequested && owned) {
                var sw = Stopwatch.StartNew();
                try {
                    long seqBefore = Interlocked.Read(ref mutationSeq);
                    using var bmp = CaptureScreenBitmap(ox, oy, w, h);
                    var (cols, rows, hashes) = TileGridDiffer.HashTiles(bmp);
                    var candidate = tileDiffer.PrepareStreamCandidate(selectedId, w, h, cols, rows, hashes);
                    if (candidate is not null && !token.IsCancellationRequested && owned) {
                        Bitmap scaled = DownscaleBitmap(bmp, maxEdge);
                        try {
                            var (bytes, mimeType) = EncodeBitmap(scaled, "jpeg", quality);
                            var b64 = Convert.ToBase64String(bytes);
                            if (b64.Length <= 524_288) {
                                var winState = SnapshotWindowsForDisplay(excludedSet, ox, oy);
                                var frame = new Dictionary<string, object> {
                                    ["displayId"] = selectedId,
                                    ["width"] = w,
                                    ["height"] = h,
                                    ["originX"] = ox,
                                    ["originY"] = oy,
                                    ["scaleFactor"] = scale,
                                    ["data"] = b64,
                                    ["mimeType"] = mimeType,
                                    ["imageWidth"] = scaled.Width,
                                    ["imageHeight"] = scaled.Height,
                                    ["frameId"] = candidate.FrameId,
                                    ["changedRatio"] = candidate.ChangedRatio,
                                    ["windows"] = winState["windows"],
                                };
                                if (winState.TryGetValue("frontmost", out var fm)) frame["frontmost"] = fm;
                                if (candidate.ChangedRect is Rectangle r) {
                                    frame["changedRect"] = new Dictionary<string, int> { ["x"] = r.X, ["y"] = r.Y, ["width"] = r.Width, ["height"] = r.Height };
                                }
                                lock (stdoutLock) {
                                    if (!token.IsCancellationRequested && owned && Interlocked.Read(ref mutationSeq) == seqBefore) {
                                        Console.WriteLine(JsonSerializer.Serialize(new Dictionary<string, object> {
                                            ["event"] = "frame",
                                            ["frame"] = frame,
                                        }));
                                        tileDiffer.CommitStreamCandidate(candidate);
                                    }
                                }
                            }
                        } finally {
                            if (!ReferenceEquals(scaled, bmp)) scaled.Dispose();
                        }
                    }
                } catch { }
                int waitMs = Math.Max(20, intervalMs - (int)sw.ElapsedMilliseconds);
                try { if (token.WaitHandle.WaitOne(waitMs)) break; } catch (ObjectDisposedException) { break; }
            }
        }, token);
    }

    static void ReleaseInput() {
        foreach(var key in heldKeys.ToArray()) Key(key,false,true);
        foreach(var button in heldButtons.ToArray()) MouseEvent(button=="right"?0x10u:4u,0,true);
        heldButtons.Clear();
    }
    static void Release() { StopStream(); tileDiffer.Clear(); ReleaseInput(); Untag(); uiElements.Clear(); if(owned) { owned=false; desktopLock?.ReleaseMutex(); } desktopLock?.Dispose(); desktopLock=null; }
    static object Run(JsonElement p) {
        var op=p.GetProperty("operation").GetString();
        if(op=="identity") {
            var guid=Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Cryptography","MachineGuid",null)?.ToString() ?? throw Unsupported("Machine identity unavailable");
            var sid=System.Security.Principal.WindowsIdentity.GetCurrent().User?.Value ?? throw Unsupported("User identity unavailable");
            return new {computerId=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(guid+":"+sid))).ToLowerInvariant(),computerName=Environment.MachineName,platform="windows"};
        }
        if(op=="foregroundContext" || op=="foregroundApp") {
            var foreground=GetForegroundWindow(); uint pid=0;
            if(foreground!=IntPtr.Zero) GetWindowThreadProcessId(foreground,out pid);
            var result=new Dictionary<string,object>();
            if(pid==0) return result;
            result["pid"]=(int)pid;
            result["appName"]=AppName(pid,new Dictionary<uint,string>());
            try { using var process=Process.GetProcessById((int)pid); if(process.MainModule?.FileName is string executable) result["appId"]=executable; } catch { }
            if(op=="foregroundApp") return result;
            result["urlStatus"]="unavailable";
            int length=GetWindowTextLength(foreground);
            if(length>0) { var text=new StringBuilder(length+1); GetWindowText(foreground,text,text.Capacity); result["title"]=text.ToString(); }
            return result;
        }
        if(op=="frontmost") {
            var foreground=GetForegroundWindow(); uint pid=0;
            if(foreground!=IntPtr.Zero) GetWindowThreadProcessId(foreground,out pid);
            return pid==0 ? new Dictionary<string,object>() : new Dictionary<string,object>{["pid"]=(int)pid};
        }
        if(op=="release" || op=="releaseInput") {
            cleanupFailed=false;
            if(op=="release") Release(); else ReleaseInput();
            if(cleanupFailed) throw new Refusal("desktop-execution-failed","Windows could not confirm release of held input","unknown");
            return new {ok=true};
        }
        if(op=="acquire") {
            if(owned) throw new Refusal("desktop-busy","Desktop already controlled");
            desktopLock=new Mutex(false,@"Local\IntentDesktopControl");
            try { owned=desktopLock.WaitOne(0); } catch(AbandonedMutexException) { owned=true; }
            if(!owned) { desktopLock.Dispose(); desktopLock=null; throw new Refusal("desktop-busy","Desktop already controlled"); }
            lastStep=Environment.TickCount64; Ready(); return new {ok=true};
        }
        Ready();
        CheckLayout(p);
        if(op=="check") return new {ok=true};
        if(op=="layout") return Layout();
        if(op=="windows") return WindowState(p);
        if(op=="focusWindow") { FocusWindow(p); NoteMutation(); return new {ok=true}; }
        if(op=="startStream") { StartStream(p); return new {ok=true}; }
        if(op=="stopStream") { StopStream(); return new {ok=true}; }
        if(op=="capture" || op=="validateExclusion") {
            if(!OperatingSystem.IsWindowsVersionAtLeast(10,0,19041)) throw Unsupported("Capture exclusion requires Windows 10 version 2004 or newer");
            var excluded=p.GetProperty("excludedWindows").EnumerateArray().Select(e=>new IntPtr(long.Parse(e.GetString()!))).ToArray();
            if(excluded.Length==0 || excluded.Any(h=>!GetWindowDisplayAffinity(h,out var affinity)||affinity!=0x11)) throw Unsupported("The desktop indicator cannot be excluded from capture");
            if(op=="validateExclusion") return new {ok=true};
            var selected=p.GetProperty("display");
            var selectedId=selected.GetProperty("displayId").GetString() ?? "";
            var current=Layout().Select(d=>JsonSerializer.SerializeToElement(d)).SingleOrDefault(d=>d.GetProperty("displayId").GetString()==selectedId);
            if(current.ValueKind==JsonValueKind.Undefined) throw new Refusal("desktop-display-unavailable","The selected display is unavailable");
            if(!System.Text.Json.Nodes.JsonNode.DeepEquals(System.Text.Json.Nodes.JsonNode.Parse(current.GetRawText()),System.Text.Json.Nodes.JsonNode.Parse(selected.GetRawText())))
                throw new Refusal("desktop-stale-layout","Display geometry changed");
            string format = p.TryGetProperty("format", out var fp) ? (fp.GetString() ?? "png") : "png";
            int quality = p.TryGetProperty("quality", out var qp) ? qp.GetInt32() : 78;
            int maxEdge = p.TryGetProperty("maxEdge", out var mp) ? mp.GetInt32() : 0;
            string? diffFrom = p.TryGetProperty("diffFrom", out var dfp) ? dfp.GetString() : null;
            string diffMode = p.TryGetProperty("diffMode", out var dmp) ? (dmp.GetString() ?? "auto") : "auto";
            bool includeWindows = p.TryGetProperty("includeWindows", out var iwp) && iwp.GetBoolean();
            var swCap = Stopwatch.StartNew();
            Ready();
            int ox = current.GetProperty("originX").GetInt32(), oy = current.GetProperty("originY").GetInt32();
            int cx = ox, cy = oy, cw = current.GetProperty("width").GetInt32(), ch = current.GetProperty("height").GetInt32();
            Dictionary<string, int>? cropOffset = null;
            int? cropWidth = null, cropHeight = null;
            bool hasRegion = false;
            if (p.TryGetProperty("region", out var reg)) {
                hasRegion = true;
                int rx = reg.GetProperty("x").GetInt32(), ry = reg.GetProperty("y").GetInt32();
                int rw = reg.GetProperty("width").GetInt32(), rh = reg.GetProperty("height").GetInt32();
                cx = ox + rx; cy = oy + ry; cw = rw; ch = rh;
                cropOffset = new Dictionary<string, int> { ["x"] = rx, ["y"] = ry };
                cropWidth = rw; cropHeight = rh;
            }
            using var raw = CaptureScreenBitmap(cx, cy, cw, ch);
            CheckLayout(p);
            long captureMs = swCap.ElapsedMilliseconds;
            var map=JsonSerializer.Deserialize<Dictionary<string,object>>(current.GetRawText())!;
            if (includeWindows) {
                var ws = (Dictionary<string, object>)WindowState(p);
                if (ws.TryGetValue("windows", out var wins)) map["windows"] = wins;
                if (ws.TryGetValue("frontmost", out var fm)) map["frontmost"] = fm;
            }
            var swEnc = Stopwatch.StartNew();
            Bitmap sourceForEncode = raw;
            bool ownsSource = false;
            try {
                if (!hasRegion) {
                    var (cols, rows, hashes) = TileGridDiffer.HashTiles(raw);
                    if (hashes.Length > 0) {
                        var (kind, frameId, diffOf, fallback, rect, ratio) = tileDiffer.RecordAndDiff(
                            selectedId, raw.Width, raw.Height, cols, rows, hashes, diffFrom, diffMode);
                        map["frameId"] = frameId;
                        if (diffOf is not null) map["diffOf"] = diffOf;
                        if (kind == "unchanged") {
                            map["unchanged"] = true;
                            map["changedRatio"] = 0.0;
                            map["captureMs"] = captureMs;
                            map["encodeMs"] = 0L;
                            return new object[] { map };
                        }
                        if (kind == "cropped" && rect is Rectangle cr) {
                            sourceForEncode = raw.Clone(cr, raw.PixelFormat);
                            ownsSource = true;
                            cropOffset = new Dictionary<string, int> { ["x"] = cr.X, ["y"] = cr.Y };
                            cropWidth = cr.Width;
                            cropHeight = cr.Height;
                            map["changedRect"] = new Dictionary<string, int> { ["x"] = cr.X, ["y"] = cr.Y, ["width"] = cr.Width, ["height"] = cr.Height };
                            if (ratio is double rVal) map["changedRatio"] = rVal;
                        } else if (kind == "fallback") {
                            if (fallback is not null) map["diffFallback"] = fallback;
                            if (rect is Rectangle fr) {
                                map["changedRect"] = new Dictionary<string, int> { ["x"] = fr.X, ["y"] = fr.Y, ["width"] = fr.Width, ["height"] = fr.Height };
                            }
                            if (ratio is double rVal) map["changedRatio"] = rVal;
                        }
                    }
                }
                Bitmap scaled = DownscaleBitmap(sourceForEncode, maxEdge);
                try {
                    var (bytes, mimeType) = EncodeBitmap(scaled, format, quality);
                    long encodeMs = swEnc.ElapsedMilliseconds;
                    map["data"]=Convert.ToBase64String(bytes);
                    map["mimeType"]=mimeType;
                    map["imageWidth"]=scaled.Width;
                    map["imageHeight"]=scaled.Height;
                    map["captureMs"]=captureMs;
                    map["encodeMs"]=encodeMs;
                    if (cropOffset is not null) map["cropOffset"]=cropOffset;
                    if (cropWidth is int cwVal && cropHeight is int chVal) { map["cropWidth"]=cwVal; map["cropHeight"]=chVal; }
                    return new object[] { map };
                } finally {
                    if (!ReferenceEquals(scaled, sourceForEncode)) scaled.Dispose();
                }
            } finally {
                if (ownsSource) sourceForEncode.Dispose();
            }
        }
        if (op == "waitForChange") {
            var selected = p.GetProperty("display");
            int ox = selected.GetProperty("originX").GetInt32(), oy = selected.GetProperty("originY").GetInt32();
            int w = selected.GetProperty("width").GetInt32(), h = selected.GetProperty("height").GetInt32();
            int timeoutMs = p.TryGetProperty("timeoutMs", out var tp) ? Math.Clamp(tp.GetInt32(), 50, 5000) : 2000;
            int settleMs = p.TryGetProperty("settleMs", out var sp) ? Math.Clamp(sp.GetInt32(), 0, 2000) : 120;
            var sw = Stopwatch.StartNew();
            ulong initialHash;
            using (var initBmp = CaptureScreenBitmap(ox, oy, w, h)) initialHash = StrideHashBitmap(initBmp);
            ulong lastHash = initialHash;
            long lastChangeMs = 0;
            bool changed = false;
            while (sw.ElapsedMilliseconds < timeoutMs) {
                CheckNotCancelled(true);
                Ready();
                Thread.Sleep(40);
                ulong currentHash;
                using (var curBmp = CaptureScreenBitmap(ox, oy, w, h)) currentHash = StrideHashBitmap(curBmp);
                if (currentHash != initialHash) changed = true;
                if (currentHash != lastHash) {
                    lastHash = currentHash;
                    lastChangeMs = sw.ElapsedMilliseconds;
                } else if (changed && sw.ElapsedMilliseconds - lastChangeMs >= settleMs) {
                    return new { changed = true, settledMs = sw.ElapsedMilliseconds };
                }
            }
            return new { changed, settledMs = sw.ElapsedMilliseconds };
        }
        if(op=="move") {
            CheckLayout(p);
            MoveTo(p.GetProperty("display"), p.GetProperty("x").GetDouble(), p.GetProperty("y").GetDouble());
            NoteMutation();
        } else if (op == "click") {
            int? targetPid = p.TryGetProperty("targetPid", out var tp) ? tp.GetInt32() : null;
            CheckTargetPid(targetPid, false);
            CheckNotCancelled(false);
            var btn = p.TryGetProperty("button", out var bp) ? (bp.GetString() ?? "left") : "left";
            int count = p.TryGetProperty("clickCount", out var cp) ? Math.Clamp(cp.GetInt32(), 1, 2) : 1;
            try {
                MoveTo(p.GetProperty("display"), p.GetProperty("x").GetDouble(), p.GetProperty("y").GetDouble());
                for (int i = 1; i <= count; i++) {
                    CheckNotCancelled(i > 1);
                    MouseEvent(btn=="right"?8u:2u); heldButtons.Add(btn);
                    MouseEvent(btn=="right"?16u:4u); heldButtons.Remove(btn);
                }
                NoteMutation();
            } finally { ReleaseInput(); }
        } else if (op == "drag") {
            int? targetPid = p.TryGetProperty("targetPid", out var tp) ? tp.GetInt32() : null;
            CheckTargetPid(targetPid, false);
            CheckNotCancelled(false);
            var d = p.GetProperty("display");
            var from = p.GetProperty("from"); var to = p.GetProperty("to");
            double fx = from.GetProperty("x").GetDouble(), fy = from.GetProperty("y").GetDouble();
            double tx = to.GetProperty("x").GetDouble(), ty = to.GetProperty("y").GetDouble();
            int steps = p.TryGetProperty("steps", out var sp) ? Math.Clamp(sp.GetInt32(), 2, 30) : 12;
            try {
                MoveTo(d, fx, fy);
                MouseEvent(2u); heldButtons.Add("left");
                for (int i = 1; i <= steps; i++) {
                    CheckNotCancelled(true);
                    double t = (double)i / steps;
                    MoveTo(d, fx + (tx - fx) * t, fy + (ty - fy) * t);
                    Thread.Sleep(4);
                }
                MouseEvent(4u); heldButtons.Remove("left");
                NoteMutation();
            } finally { ReleaseInput(); }
        } else if(op=="button") {
            GetCursorPos(out var cursor); Target(WindowFromPoint(cursor));
            var button=p.GetProperty("button").GetString()!; bool down=p.GetProperty("down").GetBoolean();
            MouseEvent(button=="right"?(down?8u:16u):(down?2u:4u)); if(down) heldButtons.Add(button); else heldButtons.Remove(button);
            NoteMutation();
        } else if(op=="key" || op=="validateKey") {
            Target(GetForegroundWindow()); var key=Mapping(p.GetProperty("key").GetString()!); if(op=="key") { Key(key,p.GetProperty("down").GetBoolean()); NoteMutation(); }
        } else if (op == "keypress") {
            int? targetPid = p.TryGetProperty("targetPid", out var tp) ? tp.GetInt32() : null;
            Target(GetForegroundWindow());
            var mainKey = Mapping(p.GetProperty("key").GetString()!);
            var mods = p.TryGetProperty("modifiers", out var mp)
                ? mp.EnumerateArray().Select(m => Mapping(m.GetString()!)).ToArray()
                : Array.Empty<ushort>();
            CheckTargetPid(targetPid, false);
            CheckNotCancelled(false);
            try {
                foreach (var m in mods) Key(m, true);
                if (mods.Length > 0) CheckTargetPid(targetPid, true);
                CheckNotCancelled(mods.Length > 0);
                Key(mainKey, true);
                Key(mainKey, false);
                foreach (var m in mods.Reverse()) Key(m, false);
                NoteMutation();
            } finally { ReleaseInput(); }
        } else if(op=="text") {
            Target(GetForegroundWindow());
            foreach(char c in p.GetProperty("text").GetString()!) {
                Send(new Input {type=1,value=new Union {keyboard=new Keyboard {scan=c,flags=4}}});
                Send(new Input {type=1,value=new Union {keyboard=new Keyboard {scan=c,flags=6}}});
            }
            NoteMutation();
        } else if (op == "typeText") {
            int? targetPid = p.TryGetProperty("targetPid", out var tp) ? tp.GetInt32() : null;
            var text = p.GetProperty("text").GetString()!;
            bool injected = false;
            const int chunkSize = 16;
            try {
                for (int i = 0; i < text.Length;) {
                    CheckNotCancelled(injected);
                    CheckTargetPid(targetPid, injected);
                    Target(GetForegroundWindow());
                    int len = Math.Min(chunkSize, text.Length - i);
                    if (len > 1 && i + len < text.Length && char.IsHighSurrogate(text[i + len - 1])) len--;
                    else if (len == 1 && i + 1 < text.Length && char.IsHighSurrogate(text[i])) len = 2;
                    var batch = new Input[len * 2];
                    for (int j = 0; j < len; j++) {
                        char c = text[i + j];
                        batch[j * 2] = new Input { type = 1, value = new Union { keyboard = new Keyboard { scan = c, flags = 4 } } };
                        batch[j * 2 + 1] = new Input { type = 1, value = new Union { keyboard = new Keyboard { scan = c, flags = 6 } } };
                    }
                    SendBatch(batch);
                    injected = true;
                    i += len;
                }
            } finally {
                if (injected) NoteMutation();
            }
        } else if(op=="scroll") {
            GetCursorPos(out var cursor); Target(WindowFromPoint(cursor));
            Wheel(p.GetProperty("deltaX").GetDouble(),true); Wheel(-p.GetProperty("deltaY").GetDouble(),false);
            NoteMutation();
        } else if (op == "uiTree") {
            return BuildUiTree(p);
        } else if (op == "clickElement") {
            var eid = p.GetProperty("elementId").GetString() ?? "";
            if (!uiElements.TryGetValue(eid, out var entry))
                throw new Refusal("desktop-target-mismatch", TargetDetail, "not_started", "window_unavailable");
            int? targetPid = p.TryGetProperty("targetPid", out var tp) ? tp.GetInt32() : null;
            if (targetPid.HasValue && entry.Pid != targetPid.Value)
                throw new Refusal("desktop-target-mismatch", TargetDetail, "not_started", "window_unavailable");
            CheckTargetPid(targetPid ?? entry.Pid, false);
            CheckNotCancelled(false);
            if (entry.Element.TryGetCurrentPattern(InvokePattern.Pattern, out var invObj) && invObj is InvokePattern inv) {
                inv.Invoke();
                NoteMutation();
                return new { ok = true, method = "ax" };
            }
            var rect = entry.Element.Current.BoundingRectangle;
            if (rect.IsEmpty || !double.IsFinite(rect.X) || rect.Width <= 0 || rect.Height <= 0)
                throw new Refusal("desktop-execution-failed", "Element cannot be invoked and has no bounds", "not_started");
            CheckTargetPid(targetPid ?? entry.Pid, false);
            CheckNotCancelled(false);
            int cx = (int)Math.Round(rect.X + rect.Width / 2.0), cy = (int)Math.Round(rect.Y + rect.Height / 2.0);
            Target(WindowFromPoint(new WinPoint { x = cx, y = cy }));
            int vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
            try {
                Send(new Input { type = 0, value = new Union { mouse = new Mouse { x = (int)Math.Round((cx - vx) * 65535.0 / (vw - 1)), y = (int)Math.Round((cy - vy) * 65535.0 / (vh - 1)), flags = 0xC001 } } });
                MouseEvent(2u); heldButtons.Add("left");
                MouseEvent(4u); heldButtons.Remove("left");
                NoteMutation();
            } finally { ReleaseInput(); }
            return new { ok = true, method = "coordinate" };
        } else if (op == "setValue") {
            var eid = p.GetProperty("elementId").GetString() ?? "";
            var val = p.GetProperty("value").GetString() ?? "";
            if (!uiElements.TryGetValue(eid, out var entry))
                throw new Refusal("desktop-target-mismatch", TargetDetail, "not_started", "window_unavailable");
            int? targetPid = p.TryGetProperty("targetPid", out var tp) ? tp.GetInt32() : null;
            if (targetPid.HasValue && entry.Pid != targetPid.Value)
                throw new Refusal("desktop-target-mismatch", TargetDetail, "not_started", "window_unavailable");
            CheckTargetPid(targetPid ?? entry.Pid, false);
            CheckNotCancelled(false);
            if (entry.Element.TryGetCurrentPattern(ValuePattern.Pattern, out var vpObj) && vpObj is ValuePattern vp && !vp.Current.IsReadOnly) {
                vp.SetValue(val);
                NoteMutation();
            } else {
                throw new Refusal("desktop-execution-failed", "Element value is not directly settable via UI Automation", "not_started");
            }
        } else if (op == "pressMenu") {
            var path = p.GetProperty("path").EnumerateArray().Select(x => x.GetString() ?? "").ToArray();
            int? targetPid = p.TryGetProperty("targetPid", out var tp) ? tp.GetInt32() : null;
            CheckTargetPid(targetPid, false);
            var fg = GetForegroundWindow();
            if (fg == IntPtr.Zero) throw new Refusal("desktop-target-mismatch", TargetDetail, "not_started", "window_unavailable");
            var root = AutomationElement.FromHandle(fg) ?? throw new Refusal("desktop-execution-failed", "Application window unavailable", "not_started");
            AutomationElement current = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuBar))
                ?? throw new Refusal("desktop-execution-failed", "Application menu bar is unavailable", "not_started");
            AutomationElement? matched = null;
            foreach (var seg in path) {
                var needle = seg.Trim().ToLowerInvariant();
                var items = current.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuItem));
                AutomationElement? found = null;
                for (int i = 0; i < items.Count; i++) {
                    if (items[i].Current.Name?.Trim().ToLowerInvariant() == needle) { found = items[i]; break; }
                }
                if (found is null) throw new Refusal("desktop-execution-failed", $"Menu item '{seg}' not found", "not_started");
                matched = found;
                if (found.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out var expObj) && expObj is ExpandCollapsePattern exp) {
                    exp.Expand();
                    Thread.Sleep(30);
                }
                current = found;
            }
            if (matched is not null && matched.TryGetCurrentPattern(InvokePattern.Pattern, out var invObj) && invObj is InvokePattern inv) {
                inv.Invoke();
                NoteMutation();
            } else {
                throw new Refusal("desktop-execution-failed", "Menu item could not be triggered", "not_started");
            }
        } else throw Unsupported("Unknown helper operation");
        return new {ok=true};
    }
    static double wheelX,wheelY;
    static void Wheel(double pixels,bool horizontal) {
        if(!double.IsFinite(pixels) || Math.Abs(pixels)>int.MaxValue/3.0) throw Unsupported("Scroll delta exceeds native wheel limits");
        ref double remainder=ref (horizontal?ref wheelX:ref wheelY); remainder+=pixels*120/48;
        int units=(int)Math.Clamp(Math.Truncate(remainder),int.MinValue,int.MaxValue); remainder-=units;
        if(units!=0) MouseEvent(horizontal?0x1000u:0x800u,unchecked((uint)units));
    }
}
