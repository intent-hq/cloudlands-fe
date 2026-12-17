import Foundation
import AppKit
import ApplicationServices
import ScreenCaptureKit
import CoreMedia
import CoreVideo
import CoreImage
import ImageIO
import UniformTypeIdentifiers
import IOKit
import Darwin
import CryptoKit
import Carbon

struct Refusal: Error {
    let code: String
    let detail: String
    var execution: String = "not_started"
    var reason: String? = nil
}
func refused(_ detail: String) -> Refusal { Refusal(code: "desktop-unsupported-operation", detail: detail) }
let targetDetail = "The target window is not ready for input. Call ws.desktop.focusWindow({ windowId }) if needed, take a new screenshot to confirm the target, then retry."

// Maps an AX window element to its CGWindowID. Private but long-stable SPI; it is
// the only reliable link between the AX focused window and the CG window list.
@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ element: AXUIElement, _ identifier: UnsafeMutablePointer<CGWindowID>) -> AXError

private func monotonicMs() -> UInt64 {
    var info = mach_timebase_info_data_t()
    mach_timebase_info(&info)
    return UInt64(Double(mach_continuous_time()) * Double(info.numer) / Double(info.denom) / 1_000_000)
}

/// Thread-safe shared flags updated out-of-band by the stdin reader, CG display
/// callback, and NSWorkspace activation observer so hot loops stay lock-minimal.
private final class SharedState: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelEpochValue: UInt64 = 0
    private var frontmostPidValue: pid_t = 0
    private var displaysDirty = true
    private var displayEpochValue: UInt64 = 0
    private var cachedDisplayIds: [CGDirectDisplayID] = []
    private var cachedDescriptions: [CGDirectDisplayID: [String: Any]] = [:]

    func bumpCancel() {
        lock.lock(); cancelEpochValue &+= 1; lock.unlock()
    }
    func cancelEpoch() -> UInt64 {
        lock.lock(); defer { lock.unlock() }; return cancelEpochValue
    }
    func isCancelled(since epoch: UInt64) -> Bool {
        lock.lock(); defer { lock.unlock() }; return cancelEpochValue != epoch
    }
    func setFrontmostPid(_ pid: pid_t) {
        lock.lock(); frontmostPidValue = pid; lock.unlock()
    }
    func frontmostPid() -> pid_t {
        lock.lock(); defer { lock.unlock() }; return frontmostPidValue
    }
    func markDisplaysDirty() {
        lock.lock(); displaysDirty = true; displayEpochValue &+= 1; lock.unlock()
    }
    func displayEpoch() -> UInt64 {
        lock.lock(); defer { lock.unlock() }; return displayEpochValue
    }
    func cachedDisplays() -> ([CGDirectDisplayID], [CGDirectDisplayID: [String: Any]])? {
        lock.lock(); defer { lock.unlock() }
        if displaysDirty || cachedDisplayIds.isEmpty { return nil }
        return (cachedDisplayIds, cachedDescriptions)
    }
    func storeDisplays(_ ids: [CGDirectDisplayID], _ descs: [CGDirectDisplayID: [String: Any]]) {
        lock.lock()
        cachedDisplayIds = ids
        cachedDescriptions = descs
        displaysDirty = false
        lock.unlock()
    }
}
private let sharedState = SharedState()

private func displayReconfigCallback(_ display: CGDirectDisplayID, _ flags: CGDisplayChangeSummaryFlags, _ userInfo: UnsafeMutableRawPointer?) {
    sharedState.markDisplaysDirty()
}

// Electron documents AXManualAccessibility for third-party accessibility readers.
// Restricted to the observed Figma application/window, never a permission prompt.
private struct FigmaForegroundOwner: Equatable {
    let app: NSRunningApplication
    let element: AXUIElement
    let window: AXUIElement
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.app.processIdentifier == rhs.app.processIdentifier && CFEqual(lhs.window, rhs.window)
    }
}
private func figmaAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
private func currentFigmaOwner() -> FigmaForegroundOwner? {
    guard AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication,
          app.bundleIdentifier == "com.figma.Desktop", !app.isTerminated else { return nil }
    let element = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(element, 0.04)
    guard let value = figmaAttribute(element, kAXFocusedWindowAttribute),
          CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return FigmaForegroundOwner(app: app, element: element, window: unsafeBitCast(value, to: AXUIElement.self))
}
private let figmaAccessibility = FigmaAccessibilityReadiness<FigmaForegroundOwner>(
    current: currentFigmaOwner, alive: { !$0.app.isTerminated },
    read: { owner in
        guard let value = figmaAttribute(owner.element, "AXManualAccessibility"),
              CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
        return value as? Bool
    },
    settable: { owner in
        var settable: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(owner.element, "AXManualAccessibility" as CFString, &settable) == .success && settable.boolValue
    },
    write: { owner, enabled in
        AXUIElementSetAttributeValue(owner.element, "AXManualAccessibility" as CFString, enabled ? kCFBooleanTrue : kCFBooleanFalse) == .success
    })
private let manualAccessibility = ManualAccessibilityLeases<pid_t>(
    alive: { pid in
        guard let app = NSRunningApplication(processIdentifier: pid) else { return false }
        return !app.isTerminated
    },
    read: { pid in
        let element = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(element, 0.06)
        guard let value = figmaAttribute(element, "AXManualAccessibility"),
              CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
        return value as? Bool
    },
    settable: { pid in
        let element = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(element, 0.06)
        var settable: DarwinBoolean = false
        return AXUIElementIsAttributeSettable(element, "AXManualAccessibility" as CFString, &settable) == .success && settable.boolValue
    },
    write: { pid, enabled in
        let element = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(element, 0.06)
        return AXUIElementSetAttributeValue(element, "AXManualAccessibility" as CFString, enabled ? kCFBooleanTrue : kCFBooleanFalse) == .success
    })

private let stdoutLock = NSLock()
private func writeStdoutLineLocked(_ obj: [String: Any]) -> Bool {
    guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return true }
    let outLine = data + Data([10])
    return outLine.withUnsafeBytes { buf in
        guard let base = buf.baseAddress else { return true }
        var written = 0
        while written < outLine.count {
            let n = Darwin.write(STDOUT_FILENO, base.advanced(by: written), outLine.count - written)
            if n < 0 {
                if errno == EINTR { continue }
                return false
            }
            written += n
        }
        return true
    }
}
private func writeStdoutLine(_ obj: [String: Any]) -> Bool {
    stdoutLock.withLock { writeStdoutLineLocked(obj) }
}

private func downscaleCGImage(_ image: CGImage, maxEdge: Int) -> CGImage {
    let w = image.width, h = image.height
    let longest = max(w, h)
    guard maxEdge > 0, longest > maxEdge else { return image }
    let ratio = Double(maxEdge) / Double(longest)
    let nw = max(1, Int((Double(w) * ratio).rounded()))
    let nh = max(1, Int((Double(h) * ratio).rounded()))
    let colorSpace = image.colorSpace ?? CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil, width: nw, height: nh, bitsPerComponent: 8, bytesPerRow: 0,
        space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return image }
    ctx.interpolationQuality = .medium
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: nw, height: nh))
    return ctx.makeImage() ?? image
}

private func encodeCGImage(_ image: CGImage, format: String, quality: Int) throws -> (Data, String) {
    let data = NSMutableData()
    let isJpeg = format == "jpeg"
    let uti = (isJpeg ? UTType.jpeg.identifier : UTType.png.identifier) as CFString
    guard let output = CGImageDestinationCreateWithData(data, uti, 1, nil) else {
        throw refused("Image encoder unavailable")
    }
    let props: CFDictionary? = isJpeg
        ? ([kCGImageDestinationLossyCompressionQuality: Double(max(1, min(100, quality))) / 100.0] as CFDictionary)
        : nil
    CGImageDestinationAddImage(output, image, props)
    guard CGImageDestinationFinalize(output) else { throw refused("Image encoding failed") }
    return (data as Data, isJpeg ? "image/jpeg" : "image/png")
}

private func hashCGImageTiles(_ image: CGImage) -> (cols: Int, rows: Int, hashes: [UInt64]) {
    let w = image.width, h = image.height
    guard w > 0, h > 0 else { return (0, 0, []) }
    let bgraPremul = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    let bgraSkip = CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    let mask = CGBitmapInfo.alphaInfoMask.rawValue | CGBitmapInfo.byteOrderMask.rawValue
    let rawInfo = image.bitmapInfo.rawValue & mask
    if image.bitsPerPixel == 32, image.bitsPerComponent == 8,
       (rawInfo == bgraPremul || rawInfo == bgraSkip),
       let provider = image.dataProvider, let cfData = provider.data,
       let ptr = CFDataGetBytePtr(cfData),
       CFDataGetLength(cfData) >= image.bytesPerRow * h {
        return TileGridDiffer.hashTiles(bytes: ptr, width: w, height: h, bytesPerRow: image.bytesPerRow)
    }
    let bpr = w * 4
    var buf = [UInt8](repeating: 0, count: bpr * h)
    let colorSpace = image.colorSpace ?? CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: &buf, width: w, height: h, bitsPerComponent: 8, bytesPerRow: bpr,
        space: colorSpace, bitmapInfo: bgraPremul
    ) else { return (0, 0, []) }
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
    return buf.withUnsafeBufferPointer { ptr in
        guard let base = ptr.baseAddress else { return (0, 0, []) }
        return TileGridDiffer.hashTiles(bytes: base, width: w, height: h, bytesPerRow: bpr)
    }
}

private func resolvedAppName(_ app: NSRunningApplication?, _ fallback: String?) -> String {
    for name in [app?.localizedName, fallback, app?.executableURL?.lastPathComponent] {
        if let name, !name.isEmpty { return name }
    }
    return "Unknown application"
}

private func snapshotStreamWindows(exclusions: Set<UInt32>, displayId: CGDirectDisplayID, scale: Double) -> ([String: Any]) {
    guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return ["windows": [[String: Any]]()]
    }
    let origin = CGDisplayBounds(displayId).origin
    var apps = [pid_t: NSRunningApplication]()
    let windows = WindowList.eligible(info, excluding: exclusions).map { w -> [String: Any] in
        let app = apps[w.pid] ?? NSRunningApplication(processIdentifier: w.pid)
        apps[w.pid] = app
        var entry: [String: Any] = ["handle": String(w.handle), "pid": Int(w.pid), "appName": resolvedAppName(app, w.ownerName)]
        for (key, value) in WindowList.pixels(w.bounds, displayOrigin: origin, scale: scale) { entry[key] = value }
        if let bundle = app?.bundleIdentifier, !bundle.isEmpty { entry["bundleId"] = bundle }
        if let title = w.title { entry["title"] = title }
        return entry
    }
    var result: [String: Any] = ["windows": windows]
    let frontPid = sharedState.frontmostPid()
    if frontPid > 0, let front = NSRunningApplication(processIdentifier: frontPid) {
        var app: [String: Any] = ["appName": resolvedAppName(front, nil), "pid": Int(front.processIdentifier)]
        if let bundle = front.bundleIdentifier, !bundle.isEmpty { app["bundleId"] = bundle }
        let axApp = AXUIElementCreateApplication(front.processIdentifier)
        AXUIElementSetMessagingTimeout(axApp, 0.04)
        var value: CFTypeRef?
        if AXUIElementCopyAttributeValue(axApp, kAXFocusedWindowAttribute as CFString, &value) == .success,
           let value, CFGetTypeID(value) == AXUIElementGetTypeID() {
            var wid: CGWindowID = 0
            if _AXUIElementGetWindow(unsafeBitCast(value, to: AXUIElement.self), &wid) == .success, wid != 0 {
                app["focusedHandle"] = String(wid)
            }
        }
        result["frontmost"] = app
    }
    return result
}

/// Persistent ScreenCaptureKit stream keeping the latest display frame, tile-hash
/// diff history, and optional changed-only frame streaming for 0-RTT reads.
@available(macOS 14.0, *)
final class WarmStream: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private struct StreamConfig {
        let displayId: CGDirectDisplayID
        let width: Int
        let height: Int
        let originX: Int
        let originY: Int
        let scaleFactor: Double
        let exclusions: Set<UInt32>
        let maxEdge: Int
        let quality: Int
        let minIntervalMs: UInt64
        let displayEpoch: UInt64
    }

    private let lock = NSLock()
    private let ciContext = CIContext(options: [.useSoftwareRenderer: false])
    private let outputQueue = DispatchQueue(label: "intent.desktop.warmstream", qos: .userInteractive)
    private var stream: SCStream?
    private var displayId: CGDirectDisplayID = 0
    private var exclusions: Set<UInt32> = []
    private var streamWidth: Int = 0
    private var streamHeight: Int = 0
    private var latestImage: CGImage?
    private var latestHash: UInt64 = 0
    private var latestTiles: (cols: Int, rows: Int, hashes: [UInt64]) = (0, 0, [])
    private var latestTimeMs: UInt64 = 0
    private var latestPts: CMTime = .invalid
    private var differ = TileGridDiffer()
    private var mutationSeq: UInt64 = 0
    private var minPostMutationHostTime: CMTime = .zero
    private var streamConfig: StreamConfig?
    private var lastStreamPushMs: UInt64 = 0
    private var streamPushing = false

    func noteMutation() {
        let nowHost = CMClockGetTime(CMClockGetHostTimeClock())
        lock.withLock {
            mutationSeq &+= 1
            minPostMutationHostTime = nowHost
        }
    }

    func clearDiffHistory() {
        lock.withLock {
            differ.clear()
            streamConfig = nil
            lastStreamPushMs = 0
        }
    }

    func configureStreaming(
        displayId: CGDirectDisplayID,
        width: Int,
        height: Int,
        originX: Int,
        originY: Int,
        scaleFactor: Double,
        exclusions: Set<UInt32>,
        maxEdge: Int,
        quality: Int,
        fps: Int
    ) {
        let clampedFps = max(1, min(5, fps))
        let cfg = StreamConfig(
            displayId: displayId,
            width: width,
            height: height,
            originX: originX,
            originY: originY,
            scaleFactor: scaleFactor,
            exclusions: exclusions,
            maxEdge: max(320, min(4096, maxEdge)),
            quality: max(30, min(95, quality)),
            minIntervalMs: UInt64(1000 / clampedFps),
            displayEpoch: sharedState.displayEpoch()
        )
        lock.withLock {
            streamConfig = cfg
            lastStreamPushMs = 0
        }
    }

    func stopStreaming() {
        lock.withLock {
            streamConfig = nil
            lastStreamPushMs = 0
        }
    }

    func recordAndDiff(
        displayId: String,
        width: Int,
        height: Int,
        cols: Int,
        rows: Int,
        hashes: [UInt64],
        diffFrom: String?,
        diffMode: String
    ) -> TileDiffOutcome {
        lock.withLock {
            differ.recordAndDiff(
                displayId: displayId,
                width: width,
                height: height,
                cols: cols,
                rows: rows,
                hashes: hashes,
                diffFrom: diffFrom,
                diffMode: diffMode
            )
        }
    }

    func ensureStarted(display: SCDisplay, excluded: [SCWindow], exclusionIds: Set<UInt32>, width: Int, height: Int) async throws {
        let alreadyRunning = lock.withLock {
            stream != nil && displayId == display.displayID && exclusions == exclusionIds && streamWidth == width && streamHeight == height
        }
        if alreadyRunning { return }
        await stop()
        let filter = SCContentFilter(display: display, excludingWindows: excluded)
        let config = SCStreamConfiguration()
        config.width = width
        config.height = height
        config.showsCursor = false
        config.minimumFrameInterval = CMTime(value: 1, timescale: 10)
        config.queueDepth = 2
        config.pixelFormat = kCVPixelFormatType_32BGRA
        let sc = SCStream(filter: filter, configuration: config, delegate: self)
        try sc.addStreamOutput(self, type: .screen, sampleHandlerQueue: outputQueue)
        lock.withLock {
            stream = sc
            displayId = display.displayID
            exclusions = exclusionIds
            streamWidth = width
            streamHeight = height
            latestImage = nil
            latestHash = 0
            latestTiles = (0, 0, [])
            latestTimeMs = 0
            latestPts = .invalid
        }
        do {
            try await sc.startCapture()
        } catch {
            lock.withLock {
                if stream === sc {
                    stream = nil
                    displayId = 0
                    exclusions = []
                    streamWidth = 0
                    streamHeight = 0
                }
            }
            throw error
        }
    }

    func stop() async {
        let current: SCStream? = lock.withLock {
            let s = stream
            stream = nil
            latestImage = nil
            latestHash = 0
            latestTiles = (0, 0, [])
            latestTimeMs = 0
            latestPts = .invalid
            displayId = 0
            exclusions = []
            streamWidth = 0
            streamHeight = 0
            streamConfig = nil
            lastStreamPushMs = 0
            return s
        }
        if let current {
            try? await current.stopCapture()
        }
    }

    func snapshot(for targetDisplay: CGDirectDisplayID, exclusions targetExclusions: Set<UInt32>, width: Int, height: Int, minTimestampMs: UInt64, maxAgeMs: UInt64) -> (CGImage, UInt64, (cols: Int, rows: Int, hashes: [UInt64]))? {
        lock.lock(); defer { lock.unlock() }
        guard stream != nil, displayId == targetDisplay, exclusions == targetExclusions,
              streamWidth == width, streamHeight == height,
              let image = latestImage, latestTimeMs >= minTimestampMs,
              !(latestPts.isValid && minPostMutationHostTime.isValid && CMTimeCompare(latestPts, minPostMutationHostTime) < 0),
              monotonicMs() &- latestTimeMs <= maxAgeMs else { return nil }
        return (image, latestHash, latestTiles)
    }

    func currentHash(for targetDisplay: CGDirectDisplayID, exclusions targetExclusions: Set<UInt32>) -> UInt64? {
        lock.lock(); defer { lock.unlock() }
        guard stream != nil, displayId == targetDisplay, exclusions == targetExclusions, latestTimeMs > 0 else { return nil }
        return latestHash
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let (hash, tiles) = Self.hashBuffer(pixelBuffer)
        let ciImage = CIImage(cvPixelBuffer: pixelBuffer)
        guard let cgImage = ciContext.createCGImage(ciImage, from: ciImage.extent) else { return }
        let now = monotonicMs()
        var pendingPush: (StreamConfig, TileGridDiffer.StreamCandidate, UInt64)?
        lock.lock()
        if self.stream === stream {
            latestImage = cgImage
            latestHash = hash
            latestTiles = tiles
            latestTimeMs = now
            latestPts = pts
            if let cfg = streamConfig,
               cfg.displayId == displayId,
               cfg.exclusions == exclusions,
               sharedState.displayEpoch() == cfg.displayEpoch,
               !streamPushing,
               now &- lastStreamPushMs >= cfg.minIntervalMs,
               !(pts.isValid && minPostMutationHostTime.isValid && CMTimeCompare(pts, minPostMutationHostTime) < 0) {
                if let candidate = differ.prepareStreamCandidate(
                    displayId: String(cfg.displayId),
                    width: cgImage.width,
                    height: cgImage.height,
                    cols: tiles.cols,
                    rows: tiles.rows,
                    hashes: tiles.hashes
                ) {
                    lastStreamPushMs = now
                    streamPushing = true
                    pendingPush = (cfg, candidate, mutationSeq)
                }
            }
        }
        lock.unlock()

        guard let (cfg, candidate, pushMutationSeq) = pendingPush else { return }
        defer {
            lock.withLock { streamPushing = false }
        }
        let scaled = downscaleCGImage(cgImage, maxEdge: cfg.maxEdge)
        guard let (encoded, mimeType) = try? encodeCGImage(scaled, format: "jpeg", quality: cfg.quality) else { return }
        let b64 = encoded.base64EncodedString()
        guard b64.utf8.count <= 524_288 else { return }
        let winState = snapshotStreamWindows(exclusions: cfg.exclusions, displayId: cfg.displayId, scale: cfg.scaleFactor)
        var frame: [String: Any] = [
            "displayId": String(cfg.displayId),
            "width": cfg.width,
            "height": cfg.height,
            "originX": cfg.originX,
            "originY": cfg.originY,
            "scaleFactor": cfg.scaleFactor,
            "data": b64,
            "mimeType": mimeType,
            "imageWidth": scaled.width,
            "imageHeight": scaled.height,
            "frameId": candidate.frameId,
            "changedRatio": candidate.changedRatio,
            "windows": winState["windows"] ?? [[String: Any]](),
        ]
        if let fm = winState["frontmost"] { frame["frontmost"] = fm }
        if let r = candidate.changedRect {
            frame["changedRect"] = ["x": r.x, "y": r.y, "width": r.width, "height": r.height]
        }
        // Strict lock hierarchy (stdoutLock -> WarmStream.lock) guarantees no
        // pre-mutation or stale-topology frame is written after a command reply,
        // and streamHistory only commits frames that are actually emitted.
        stdoutLock.withLock {
            let stillValid = lock.withLock {
                self.stream === stream && streamConfig != nil && mutationSeq == pushMutationSeq && sharedState.displayEpoch() == cfg.displayEpoch
            }
            if stillValid, writeStdoutLineLocked(["event": "frame", "frame": frame]) {
                lock.withLock { differ.commitStreamCandidate(candidate) }
            }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        lock.lock()
        if self.stream === stream {
            self.stream = nil
            latestImage = nil
            latestTiles = (0, 0, [])
            latestTimeMs = 0
            latestPts = .invalid
        }
        lock.unlock()
    }

    private static func hashBuffer(_ buffer: CVPixelBuffer) -> (UInt64, (cols: Int, rows: Int, hashes: [UInt64])) {
        CVPixelBufferLockBaseAddress(buffer, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buffer) else { return (0, (0, 0, [])) }
        let bytesPerRow = CVPixelBufferGetBytesPerRow(buffer)
        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        let total = bytesPerRow * height
        if total <= 0 { return (0, (0, 0, [])) }
        let ptr = base.assumingMemoryBound(to: UInt64.self)
        let count = total / MemoryLayout<UInt64>.size
        let step = max(1, count / 1024)
        var hash: UInt64 = 14695981039346656037
        var i = 0
        while i < count {
            hash ^= ptr[i]
            hash &*= 1099511628211
            i += step
        }
        let u8 = base.assumingMemoryBound(to: UInt8.self)
        let tiles = TileGridDiffer.hashTiles(bytes: u8, width: width, height: height, bytesPerRow: bytesPerRow)
        return (hash, tiles)
    }
}

private let interactiveRoles: Set<String> = [
    "AXButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXTextField", "AXTextArea",
    "AXSearchField", "AXComboBox", "AXPopUpButton", "AXMenuButton", "AXMenuItem",
    "AXTab", "AXSlider", "AXSwitch", "AXDisclosureTriangle", "AXIncrementor",
    "AXCell", "AXRow", "AXOutlineRow", "AXStaticText", "AXHeading", "AXTabGroup",
]

// Runs on one actor. Pipe EOF releases held input and the flock; an out-of-band
// stdin cancel flag interrupts compound actions in <1 ms without per-char IPCs.
@available(macOS 14.0, *)
actor Desktop {
    var lockFD: Int32 = -1
    var keys = Set<CGKeyCode>()
    var buttons = Set<String>()
    var position = CGPoint.zero
    var lastStep: UInt64 = 0
    var flags: CGEventFlags = []
    var permissionPrompts = PermissionPrompts()
    var permissionReadiness = PermissionReadiness()
    var permissionProbe: Task<Void, Never>?
    let warmStream = WarmStream()
    var axElements: [String: (element: AXUIElement, pid: pid_t)] = [:]
    var nextElementId = 1
    var currentCommandEpoch: UInt64 = 0
    var lastMutatingInputMs: UInt64 = 0

    func milliseconds() -> UInt64 { monotonicMs() }
    func identity() throws -> [String: Any] {
        let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
        guard service != 0 else { throw refused("Machine identity unavailable") }
        defer { IOObjectRelease(service) }
        guard let uuid = IORegistryEntryCreateCFProperty(service, "IOPlatformUUID" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? String else { throw refused("Machine identity unavailable") }
        let id = SHA256.hash(data: Data("\(uuid):\(getuid())".utf8)).map { String(format: "%02x", $0) }.joined()
        return ["computerId": id, "computerName": Host.current().localizedName ?? ProcessInfo.processInfo.hostName, "platform": "macos"]
    }
    func checkNotCancelled(executed: Bool = false) throws {
        if sharedState.isCancelled(since: currentCommandEpoch) {
            throw Refusal(code: "desktop-not-active", detail: "Desktop action was cancelled", execution: executed ? "partial" : "not_started")
        }
    }
    func ready() throws {
        guard lockFD >= 0 else { throw Refusal(code: "desktop-not-active", detail: "The desktop lock is not held") }
        if milliseconds() - lastStep >= 15000 { releaseSync(); throw Refusal(code: "desktop-not-active", detail: "Native desktop lease expired") }
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any], session["CGSSessionScreenIsLocked"] as? Bool != true,
              session[kCGSessionOnConsoleKey as String] as? Bool == true else { releaseSync(); throw refused("The Mac session is locked or not on console") }
        let accessibility = AXIsProcessTrusted(), screenRecording = CGPreflightScreenCaptureAccess()
        guard accessibility && screenRecording else {
            let missing = [accessibility ? nil : "Accessibility", screenRecording ? nil : "Screen Recording"].compactMap { $0 }.joined(separator: " and ")
            releaseSync(); throw Refusal(code: "desktop-os-permission-required", detail: "macOS has not granted \(missing) to the desktop helper. Use Intent's Allow button to set up permissions. Enable the Intent entry shown by macOS in System Settings > Privacy & Security; if macOS asks to quit and reopen Intent, do so before requesting a new desktop session.")
        }
        lastStep = milliseconds()
    }
    func watchdog() async {
        figmaAccessibility.validate(now: UInt64(ProcessInfo.processInfo.systemUptime * 1000))
        if lockFD < 0 { manualAccessibility.retireAll() }
        if permissionReadiness.expire(now: milliseconds()) {
            permissionProbe?.cancel()
        }
        if lockFD >= 0 && milliseconds() - lastStep >= 15000 { await release() }
    }
    func displaysAndDescriptions() throws -> ([CGDirectDisplayID], [CGDirectDisplayID: [String: Any]]) {
        if let cached = sharedState.cachedDisplays() { return cached }
        var ids = [CGDirectDisplayID](repeating: 0, count: 64), count: UInt32 = 0
        guard CGGetActiveDisplayList(64, &ids, &count) == .success else { throw refused("Display enumeration failed") }
        let active = Array(ids.prefix(Int(count))).sorted()
        var map = [CGDirectDisplayID: [String: Any]]()
        for id in active {
            let bounds = CGDisplayBounds(id)
            let mode = CGDisplayCopyDisplayMode(id)
            let scale = mode.map { Double($0.pixelWidth) / Double($0.width) } ?? 1
            let width = Int((bounds.width * scale).rounded())
            let height = Int((bounds.height * scale).rounded())
            map[id] = [
                "displayId": String(id), "width": width, "height": height,
                "originX": Int((bounds.origin.x * scale).rounded()),
                "originY": Int((bounds.origin.y * scale).rounded()),
                "scaleFactor": scale,
            ]
        }
        sharedState.storeDisplays(active, map)
        return (active, map)
    }
    func displays() throws -> [CGDirectDisplayID] { try displaysAndDescriptions().0 }
    func description(_ id: CGDirectDisplayID) throws -> [String: Any] {
        if let desc = try displaysAndDescriptions().1[id] { return desc }
        let bounds = CGDisplayBounds(id)
        let mode = CGDisplayCopyDisplayMode(id)
        let scale = mode.map { Double($0.pixelWidth) / Double($0.width) } ?? 1
        return [
            "displayId": String(id),
            "width": Int((bounds.width * scale).rounded()),
            "height": Int((bounds.height * scale).rounded()),
            "originX": Int((bounds.origin.x * scale).rounded()),
            "originY": Int((bounds.origin.y * scale).rounded()),
            "scaleFactor": scale,
        ]
    }
    func checkLayout(_ p: [String: Any]) throws {
        if let expected = p["layout"] as? [[String: Any]] {
            let (ids, descs) = try displaysAndDescriptions()
            let current = ids.compactMap { descs[$0] }
            guard NSArray(array: current).isEqual(to: expected) else {
                throw Refusal(code: "desktop-stale-layout", detail: "Display topology changed")
            }
        }
    }
    func mapping(_ key: String) throws -> CGKeyCode {
        let named: [String: CGKeyCode] = ["Enter":36,"Tab":48,"Escape":53,"Backspace":51,"Delete":117,"Home":115,"End":119,"PageUp":116,"PageDown":121,"ArrowUp":126,"ArrowDown":125,"ArrowLeft":123,"ArrowRight":124,"Space":49,"Shift":56,"Control":59,"Alt":58,"Meta":55,
            "F1":122,"F2":120,"F3":99,"F4":118,"F5":96,"F6":97,"F7":98,"F8":100,"F9":101,"F10":109,"F11":103,"F12":111,"F13":105,"F14":107,"F15":113,"F16":106,"F17":64,"F18":79,"F19":80,"F20":90]
        if let code = named[key] { return code }
        guard let source = TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue(),
              let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else { throw refused("Keyboard layout unavailable") }
        let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue()
        let layout = unsafeBitCast(CFDataGetBytePtr(data), to: UnsafePointer<UCKeyboardLayout>.self)
        for code in CGKeyCode(0)...CGKeyCode(127) {
            var dead: UInt32 = 0, length = 0
            var chars = [UniChar](repeating: 0, count: 8)
            let status = UCKeyTranslate(layout, code, UInt16(kUCKeyActionDown), 0, UInt32(LMGetKbdType()), OptionBits(kUCKeyTranslateNoDeadKeysBit), &dead, 8, &length, &chars)
            if status == noErr && String(utf16CodeUnits: chars, count: length) == key { return code }
        }
        throw refused("This key has no mapping in the active macOS keyboard layout")
    }
    func key(_ code: CGKeyCode, _ down: Bool) throws {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { throw refused("Cannot create native key event") }
        let modifier: [CGKeyCode: CGEventFlags] = [56:.maskShift,59:.maskControl,58:.maskAlternate,55:.maskCommand]
        if let flag = modifier[code] { if down { flags.insert(flag) } else { flags.remove(flag) } }
        event.flags = flags; event.post(tap: .cghidEventTap)
        if down { keys.insert(code) } else { keys.remove(code) }
    }
    func button(_ name: String, _ down: Bool, _ count: Int64 = 1) throws {
        let right = name == "right"
        let type: CGEventType = right ? (down ? .rightMouseDown : .rightMouseUp) : (down ? .leftMouseDown : .leftMouseUp)
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: position, mouseButton: right ? .right : .left) else { throw refused("Cannot create native mouse event") }
        event.setIntegerValueField(.mouseEventClickState, value: count); event.flags = flags; event.post(tap: .cghidEventTap)
        if down { buttons.insert(name) } else { buttons.remove(name) }
    }
    func movePointer(_ display: [String: Any], x: Double, y: Double) throws {
        guard let text = display["displayId"] as? String, let id = UInt32(text) else { throw refused("Invalid pointer coordinates") }
        let actual = try description(id)
        guard NSDictionary(dictionary: actual).isEqual(to: display), try displays().contains(id) else {
            throw Refusal(code: "desktop-stale-layout", detail: "Display geometry changed")
        }
        let bounds = CGDisplayBounds(id), scale = actual["scaleFactor"] as! Double
        guard x >= 0 && y >= 0 && x < Double(actual["width"] as! Int) && y < Double(actual["height"] as! Int) else { throw refused("Pointer outside display") }
        position = CGPoint(x: bounds.origin.x + x / scale, y: bounds.origin.y + y / scale)
        let type: CGEventType = buttons.contains("left") ? .leftMouseDragged : .mouseMoved
        guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: position, mouseButton: .left) else { throw refused("Cannot create pointer event") }
        event.flags = flags; event.post(tap: .cghidEventTap)
    }
    func checkTargetPid(_ targetPid: pid_t?, executed: Bool) async throws {
        guard let targetPid else { return }
        let live = await frontmostPid()
        if live != targetPid {
            throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, execution: executed ? "partial" : "not_started", reason: "not_frontmost")
        }
    }
    func eligibleWindows(_ exclusions: Set<UInt32>) throws -> [WindowEntry] {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            throw Refusal(code: "desktop-execution-failed", detail: "Window enumeration failed")
        }
        return WindowList.eligible(info, excluding: exclusions)
    }
    func axWindows(_ app: AXUIElement) -> [AXUIElement] {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success else { return [] }
        return value as? [AXUIElement] ?? []
    }
    func windowNumber(_ element: AXUIElement) -> CGWindowID? {
        var id: CGWindowID = 0
        return _AXUIElementGetWindow(element, &id) == .success && id != 0 ? id : nil
    }
    func application(_ pid: pid_t) -> AXUIElement {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.5)
        return app
    }
    func focusedWindow(_ pid: pid_t) -> CGWindowID? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(application(pid), kAXFocusedWindowAttribute as CFString, &value) == .success,
              let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return windowNumber(value as! AXUIElement)
    }
    func frontmostPid() async -> pid_t? {
        let pid = await MainActor.run { NSWorkspace.shared.frontmostApplication?.processIdentifier }
        if let pid { sharedState.setFrontmostPid(pid) }
        return pid
    }
    func appName(_ app: NSRunningApplication?, _ fallback: String?) -> String {
        for name in [app?.localizedName, fallback, app?.executableURL?.lastPathComponent] {
            if let name, !name.isEmpty { return name }
        }
        return "Unknown application"
    }
    func windowState(_ p: [String: Any]) async throws -> [String: Any] {
        let exclusions = Set((p["excludedWindows"] as? [String] ?? []).compactMap(UInt32.init))
        var origin = CGPoint.zero, scale = 1.0
        if let d = p["display"] as? [String: Any] {
            guard let text = d["displayId"] as? String, let id = UInt32(text), try displays().contains(id),
                  NSDictionary(dictionary: try description(id)).isEqual(to: d) else {
                throw Refusal(code: "desktop-stale-layout", detail: "Display geometry changed")
            }
            origin = CGDisplayBounds(id).origin
            scale = (d["scaleFactor"] as? NSNumber)?.doubleValue ?? 1
        }
        let frontPid = await frontmostPid()
        var apps = [pid_t: NSRunningApplication]()
        let windows = try eligibleWindows(exclusions).map { w -> [String: Any] in
            let app = apps[w.pid] ?? NSRunningApplication(processIdentifier: w.pid)
            apps[w.pid] = app
            var entry: [String: Any] = ["handle": String(w.handle), "pid": Int(w.pid), "appName": appName(app, w.ownerName)]
            for (key, value) in WindowList.pixels(w.bounds, displayOrigin: origin, scale: scale) { entry[key] = value }
            if let bundle = app?.bundleIdentifier, !bundle.isEmpty { entry["bundleId"] = bundle }
            if let title = w.title { entry["title"] = title }
            return entry
        }
        var result: [String: Any] = ["windows": windows]
        if let frontPid, let front = NSRunningApplication(processIdentifier: frontPid) {
            var app: [String: Any] = ["appName": appName(front, nil), "pid": Int(front.processIdentifier)]
            if let bundle = front.bundleIdentifier, !bundle.isEmpty { app["bundleId"] = bundle }
            if let focused = focusedWindow(front.processIdentifier) { app["focusedHandle"] = String(focused) }
            result["frontmost"] = app
        }
        return result
    }
    func focus(_ p: [String: Any]) async throws {
        guard let text = p["handle"] as? String, let handle = UInt32(text),
              let pid = (p["pid"] as? NSNumber)?.int32Value else { throw refused("Invalid window target") }
        let exclusions = Set((p["excludedWindows"] as? [String] ?? []).compactMap(UInt32.init))
        guard try eligibleWindows(exclusions).contains(where: { $0.handle == handle && $0.pid == pid }),
              let running = NSRunningApplication(processIdentifier: pid) else {
            throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
        }
        let app = application(pid)
        func raise() {
            guard let window = axWindows(app).first(where: { windowNumber($0) == handle }) else { return }
            AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
            AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        }
        raise()
        AXUIElementSetAttributeValue(app, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
        running.activate(options: [])
        var raisedInFront = false
        for _ in 0..<40 {
            var isFront = sharedState.frontmostPid() == pid
            if !isFront { isFront = (await frontmostPid()) == pid }
            if isFront {
                if focusedWindow(pid) == handle { return }
                if !raisedInFront { raise(); raisedInFront = true }
            }
            try await Task.sleep(nanoseconds: 25_000_000)
            try ready()
            try checkNotCancelled(executed: true)
        }
    }
    private func downscaleImage(_ image: CGImage, maxEdge: Int) -> CGImage {
        downscaleCGImage(image, maxEdge: maxEdge)
    }
    private func encodeImage(_ image: CGImage, format: String, quality: Int) throws -> (Data, String) {
        try encodeCGImage(image, format: format, quality: quality)
    }
    private func axAttr(_ element: AXUIElement, _ name: String) -> AnyObject? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
    }
    private func axBounds(_ element: AXUIElement) -> CGRect? {
        var posRef: CFTypeRef?, sizeRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &posRef) == .success,
              AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeRef) == .success,
              let posVal = posRef, let sizeVal = sizeRef,
              CFGetTypeID(posVal) == AXValueGetTypeID(), CFGetTypeID(sizeVal) == AXValueGetTypeID() else { return nil }
        var pt = CGPoint.zero, sz = CGSize.zero
        guard AXValueGetValue(posVal as! AXValue, .cgPoint, &pt),
              AXValueGetValue(sizeVal as! AXValue, .cgSize, &sz),
              sz.width > 0, sz.height > 0 else { return nil }
        return CGRect(origin: pt, size: sz)
    }
    private func axActions(_ element: AXUIElement) -> [String] {
        var names: CFArray?
        guard AXUIElementCopyActionNames(element, &names) == .success, let list = names as? [String] else { return [] }
        return list
    }
    private func hasPopulatedWebArea(_ root: AXUIElement, deadline: UInt64) throws -> Bool {
        var q: [(AXUIElement, Int)] = [(root, 0)]
        var head = 0
        var seen = 0
        while head < q.count && seen < 40 {
            try checkNotCancelled(executed: false)
            let now = monotonicMs()
            guard now < deadline else { return false }
            let remainingSec = max(0.01, min(0.08, Double(deadline - now) / 1000.0))
            let (el, d) = q[head]
            head += 1
            seen += 1
            AXUIElementSetMessagingTimeout(el, Float(remainingSec))
            if (axAttr(el, kAXRoleAttribute) as? String) == "AXWebArea" {
                try checkNotCancelled(executed: false)
                let afterRole = monotonicMs()
                guard afterRole < deadline else { return false }
                AXUIElementSetMessagingTimeout(el, Float(max(0.01, min(0.08, Double(deadline - afterRole) / 1000.0))))
                if let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement], !kids.isEmpty {
                    return true
                }
            } else if d < 4 {
                try checkNotCancelled(executed: false)
                let afterCheck = monotonicMs()
                guard afterCheck < deadline else { return false }
                AXUIElementSetMessagingTimeout(el, Float(max(0.01, min(0.08, Double(deadline - afterCheck) / 1000.0))))
                if let kids = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] {
                    for k in kids { q.append((k, d + 1)) }
                }
            }
        }
        return false
    }
    private func buildUiTree(_ p: [String: Any]) async throws -> [String: Any] {
        let exclusions = Set((p["excludedWindows"] as? [String] ?? []).compactMap(UInt32.init))
        let maxDepth = min(20, max(1, (p["maxDepth"] as? NSNumber)?.intValue ?? 6))
        let maxNodes = min(500, max(1, (p["maxNodes"] as? NSNumber)?.intValue ?? 120))
        let interactiveOnly = (p["interactiveOnly"] as? Bool) ?? true
        let query = (p["query"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        let pid: pid_t
        let handle: CGWindowID
        if let pidNum = p["pid"] as? NSNumber, let handleStr = p["handle"] as? String, let h = UInt32(handleStr) {
            pid = pidNum.int32Value
            handle = h
        } else {
            guard let frontPid = await frontmostPid(), let focused = focusedWindow(frontPid) else {
                throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
            }
            pid = frontPid
            handle = focused
        }
        guard let winEntry = try eligibleWindows(exclusions).first(where: { $0.handle == handle && $0.pid == pid }) else {
            throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
        }
        let appEl = application(pid)
        AXUIElementSetMessagingTimeout(appEl, 0.08)
        guard let axWin = axWindows(appEl).first(where: { windowNumber($0) == handle }) else {
            throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
        }
        if manualAccessibility.enable(pid) {
            let settleDeadline = monotonicMs() + 250
            while monotonicMs() < settleDeadline {
                try checkNotCancelled(executed: false)
                if try hasPopulatedWebArea(axWin, deadline: settleDeadline) { break }
                let now = monotonicMs()
                guard now < settleDeadline else { break }
                let sleepMs = min(30, settleDeadline - now)
                try? await Task.sleep(nanoseconds: sleepMs * 1_000_000)
            }
            try checkNotCancelled(executed: false)
            AXUIElementSetMessagingTimeout(axWin, 0.08)
        }

        var origin = CGPoint.zero, scale = 1.0
        if let d = p["display"] as? [String: Any], let text = d["displayId"] as? String, let id = UInt32(text) {
            origin = CGDisplayBounds(id).origin
            scale = (d["scaleFactor"] as? NSNumber)?.doubleValue ?? 1
        } else if let firstId = try displays().first {
            origin = CGDisplayBounds(firstId).origin
            scale = (try description(firstId)["scaleFactor"] as? Double) ?? 1
        }

        let transparentContainers: Set<String> = [
            "AXGroup", "AXWebArea", "AXScrollArea", "AXSplitGroup", "AXLayoutArea", "AXGenericElement",
        ]
        let maxRawDepth = min(32, max(maxDepth * 4, 16))
        let deadline = monotonicMs() + 450
        axElements.removeAll(keepingCapacity: true)
        var nodes = [[String: Any]]()
        var queue: [(AXUIElement, Int, Int)] = [(axWin, 0, 0)]
        var head = 0
        var visited = 0
        var truncated = false
        let maxVisited = max(1200, maxNodes * 10)

        while head < queue.count && nodes.count < maxNodes && visited < maxVisited {
            try checkNotCancelled(executed: false)
            let now = monotonicMs()
            guard now < deadline else { break }
            let (el, semanticDepth, rawDepth) = queue[head]
            head += 1
            visited += 1
            AXUIElementSetMessagingTimeout(el, Float(max(0.01, min(0.08, Double(deadline - now) / 1000.0))))
            if (axAttr(el, "AXHidden") as? Bool) == true { continue }
            let role = (axAttr(el, kAXRoleAttribute) as? String) ?? ""
            let title = (axAttr(el, kAXTitleAttribute) as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let desc = (axAttr(el, kAXDescriptionAttribute) as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawVal = axAttr(el, kAXValueAttribute)
            let valStr: String? = (rawVal as? String).map { String($0.prefix(200)) }
            let enabled = (axAttr(el, kAXEnabledAttribute) as? Bool) ?? true
            let focused = axAttr(el, kAXFocusedAttribute) as? Bool
            let actions = axActions(el)
            let isInteractive = interactiveRoles.contains(role) || actions.contains(kAXPressAction) || actions.contains("AXConfirm")
            let hasText = !(title?.isEmpty ?? true) || !(desc?.isEmpty ?? true) || !(valStr?.isEmpty ?? true)
            let matchesQuery: Bool = {
                guard let q = query, !q.isEmpty else { return true }
                return (title?.lowercased().contains(q) == true)
                    || (desc?.lowercased().contains(q) == true)
                    || (valStr?.lowercased().contains(q) == true)
                    || role.lowercased().contains(q)
            }()
            if rawDepth > 0 && !role.isEmpty && (!interactiveOnly || (isInteractive && (hasText || actions.contains(kAXPressAction)))) && matchesQuery {
                let eid = "el-\(nextElementId)"
                nextElementId += 1
                axElements[eid] = (el, pid)
                var node: [String: Any] = ["elementId": eid, "role": role, "enabled": enabled, "depth": rawDepth]
                if let t = title, !t.isEmpty { node["title"] = String(t.prefix(200)) }
                if let d = desc, !d.isEmpty { node["label"] = String(d.prefix(200)) }
                if let v = valStr, !v.isEmpty { node["value"] = v }
                if let f = focused, f { node["focused"] = true }
                if let rect = axBounds(el) {
                    node["bounds"] = WindowList.pixels(rect, displayOrigin: origin, scale: scale)
                }
                if !actions.isEmpty { node["actions"] = Array(actions.prefix(8)) }
                nodes.append(node)
            }
            let isTransparent = interactiveOnly && rawDepth > 0 && !isInteractive
                && (role == "AXWebArea" || (transparentContainers.contains(role) && !hasText))
            let nextSemanticDepth = isTransparent ? semanticDepth : semanticDepth + 1
            if nextSemanticDepth <= maxDepth && rawDepth < maxRawDepth, let children = axAttr(el, kAXChildrenAttribute) as? [AXUIElement] {
                for child in children {
                    queue.append((child, nextSemanticDepth, rawDepth + 1))
                }
            }
        }
        if head < queue.count { truncated = true }
        let running = NSRunningApplication(processIdentifier: pid)
        var res: [String: Any] = [
            "handle": String(handle),
            "pid": Int(pid),
            "appName": appName(running, winEntry.ownerName),
            "nodes": nodes,
            "truncated": truncated,
        ]
        if let title = winEntry.title { res["title"] = title }
        return res
    }
    func releaseInput() {
        for code in Array(keys) { try? key(code, false) }
        for name in Array(buttons) { try? button(name, false) }
        keys.removeAll(); buttons.removeAll(); flags = []
    }
    func releaseSync() {
        figmaAccessibility.retire()
        manualAccessibility.retireAll()
        warmStream.clearDiffHistory()
        releaseInput()
        axElements.removeAll()
        if lockFD >= 0 { flock(lockFD, LOCK_UN); close(lockFD); lockFD = -1 }
    }
    func release() async {
        releaseSync()
        await warmStream.stop()
    }
    func run(_ p: [String: Any], commandEpoch: UInt64) async throws -> Any {
        currentCommandEpoch = commandEpoch
        guard let op = p["operation"] as? String else { throw refused("Missing operation") }
        if op == "identity" { return try identity() }
        if op == "requestPermissions" {
            guard lockFD < 0 else { throw Refusal(code: "desktop-busy", detail: "Desktop control is already active") }
            guard let computerId = p["computerId"] as? String, try identity()["computerId"] as? String == computerId else { throw refused("Permission request targets another computer") }
            guard let session = CGSessionCopyCurrentDictionary() as? [String: Any], session["CGSSessionScreenIsLocked"] as? Bool != true,
                  session[kCGSessionOnConsoleKey as String] as? Bool == true else { throw refused("The Mac session is locked or not on console") }
            guard let requestId = p["requestId"] as? String, !requestId.isEmpty else { throw refused("Missing permission request identity") }
            let accessibility = AXIsProcessTrusted(), screenRecording = CGPreflightScreenCaptureAccess()
            let prompts = permissionPrompts.due(accessibility: accessibility, screenRecording: screenRecording)
            if !prompts.isEmpty {
                DispatchQueue.main.async {
                    for prompt in prompts {
                        switch prompt {
                        case .accessibility:
                            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
                        case .screenRecording:
                            _ = CGRequestScreenCaptureAccess()
                        }
                    }
                }
            }
            let previous = permissionReadiness.generation
            let token = permissionReadiness.observe(requestId: requestId, granted: accessibility && screenRecording, now: milliseconds())
            if previous != permissionReadiness.generation { permissionProbe?.cancel() }
            if let token = token {
                permissionProbe = Task {
                    do {
                        _ = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                        self.permissionReadiness.complete(token, ready: !Task.isCancelled)
                    } catch {
                        self.permissionReadiness.complete(token, ready: false)
                    }
                    self.permissionProbe = nil
                }
            }
            return ["accessibility": accessibility, "screenRecording": screenRecording, "screenCapture": permissionReadiness.status(for: requestId)]
        }
        if op == "foregroundApp" || op == "foregroundContext" {
            return await MainActor.run {
                guard let application = NSWorkspace.shared.frontmostApplication else { return [String: Any]() }
                var result: [String: Any] = ["pid": Int(application.processIdentifier)]
                result["appId"] = application.bundleIdentifier
                result["appName"] = application.localizedName
                if op == "foregroundApp" { return result }
                figmaAccessibility.validate(now: UInt64(ProcessInfo.processInfo.systemUptime * 1000))
                guard AXIsProcessTrusted() else { result["urlStatus"] = "permission-required"; return result }
                let deadline = Date().addingTimeInterval(0.45)
                let element = AXUIElementCreateApplication(application.processIdentifier)
                AXUIElementSetMessagingTimeout(element, 0.06)
                func attribute(_ item: AXUIElement, _ name: String) -> CFTypeRef? {
                    guard Date() < deadline else { return nil }
                    var value: CFTypeRef?
                    return AXUIElementCopyAttributeValue(item, name as CFString, &value) == .success ? value : nil
                }
                func urlValue(_ value: CFTypeRef?) -> String? {
                    if let value = value as? String, !value.isEmpty { return value }
                    if let value = value as? URL { return value.absoluteString }
                    return nil
                }
                func webUrl(_ item: AXUIElement) -> String? {
                    guard attribute(item, kAXRoleAttribute) as? String == "AXWebArea",
                          let value = urlValue(attribute(item, "AXURL")),
                          let parsed = URL(string: value), ["http", "https"].contains(parsed.scheme ?? "") else { return nil }
                    return value
                }
                guard let windowValue = attribute(element, kAXFocusedWindowAttribute) else { result["urlStatus"] = "unavailable"; return result }
                let focusedWindow = unsafeBitCast(windowValue, to: AXUIElement.self)
                if application.bundleIdentifier == "com.figma.Desktop" {
                    let owner = FigmaForegroundOwner(app: application, element: element, window: focusedWindow)
                    figmaAccessibility.observe(owner, now: UInt64(ProcessInfo.processInfo.systemUptime * 1000))
                }
                result["title"] = attribute(focusedWindow, kAXTitleAttribute) as? String
                if let document = urlValue(attribute(focusedWindow, kAXDocumentAttribute)) { result["url"] = document }
                if result["url"] == nil, let focusedValue = attribute(element, kAXFocusedUIElementAttribute) {
                    var item = unsafeBitCast(focusedValue, to: AXUIElement.self)
                    for _ in 0..<12 {
                        if let document = urlValue(attribute(item, kAXDocumentAttribute)) {
                            result["url"] = document; break
                        }
                        if let url = webUrl(item) { result["url"] = url; break }
                        guard let parent = attribute(item, kAXParentAttribute) else { break }
                        item = unsafeBitCast(parent, to: AXUIElement.self)
                    }
                }
                if result["url"] == nil {
                    var queue: [AXUIElement] = [focusedWindow]
                    var urls = Set<String>()
                    var visited = 0
                    var truncated = false
                    while !queue.isEmpty && visited < 64 && Date() < deadline {
                        let item = queue.removeFirst(); visited += 1
                        if attribute(item, "AXHidden") as? Bool == true { continue }
                        if let url = webUrl(item) { urls.insert(url) }
                        if let children = attribute(item, kAXChildrenAttribute) as? [AXUIElement] {
                            let remaining = max(0, 64 - visited - queue.count)
                            if children.count > remaining { truncated = true }
                            queue.append(contentsOf: children.prefix(remaining))
                        }
                    }
                    if !truncated && queue.isEmpty && Date() < deadline && urls.count == 1 { result["url"] = urls.first }
                }
                guard NSWorkspace.shared.frontmostApplication?.processIdentifier == application.processIdentifier else { return [String: Any]() }
                if application.bundleIdentifier == "com.figma.Desktop" {
                    guard let current = currentFigmaOwner(), CFEqual(current.window, focusedWindow) else {
                        figmaAccessibility.retire(); return [String: Any]()
                    }
                }
                result["urlStatus"] = result["url"] == nil ? "unavailable" : "available"
                return result
            }
        }
        if op == "frontmost" {
            guard let pid = await frontmostPid() else { return [String: Any]() }
            return ["pid": Int(pid)]
        }
        if op == "release" { await release(); return ["ok": true] }
        if op == "releaseInput" { releaseInput(); return ["ok": true] }
        if op == "acquire" {
            guard lockFD < 0 else { throw Refusal(code: "desktop-busy", detail: "Desktop already controlled") }
            let directory = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/IntentDesktop")
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            let fd = open(directory.appendingPathComponent("control.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
            guard fd >= 0 else { throw refused("Cannot open desktop lock") }
            guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { close(fd); throw Refusal(code: "desktop-busy", detail: "Desktop already controlled") }
            lockFD = fd; lastStep = milliseconds(); try ready(); return ["ok": true]
        }
        try ready()
        try checkLayout(p)
        switch op {
        case "check": return ["ok": true]
        case "layout":
            let (ids, descs) = try displaysAndDescriptions()
            return ids.compactMap { descs[$0] }
        case "windows": return try await windowState(p)
        case "focusWindow":
            try await focus(p)
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "startStream":
            let exclusions = Set((p["excludedWindows"] as? [String] ?? []).compactMap(UInt32.init))
            guard !exclusions.isEmpty else { throw refused("Desktop indicator exclusion is unavailable") }
            guard let selected = p["display"] as? [String: Any], let text = selected["displayId"] as? String,
                  let selectedId = UInt32(text), try displays().contains(selectedId) else {
                throw Refusal(code: "desktop-display-unavailable", detail: "The selected display is unavailable")
            }
            let info = try description(selectedId)
            guard NSDictionary(dictionary: info).isEqual(to: selected) else {
                throw Refusal(code: "desktop-stale-layout", detail: "Display geometry changed")
            }
            let nativeW = info["width"] as! Int
            let nativeH = info["height"] as! Int
            let originX = info["originX"] as! Int
            let originY = info["originY"] as! Int
            let scaleFactor = info["scaleFactor"] as! Double
            let maxEdge = (p["maxEdge"] as? NSNumber)?.intValue ?? 1280
            let quality = (p["quality"] as? NSNumber)?.intValue ?? 78
            let fps = (p["fps"] as? NSNumber)?.intValue ?? 3
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            let excluded = content.windows.filter { exclusions.contains($0.windowID) }
            guard Set(excluded.map(\.windowID)) == exclusions else { throw refused("Cannot identify every desktop indicator window") }
            guard let display = content.displays.first(where: { $0.displayID == selectedId }) else { throw refused("Display changed during stream start") }
            try await warmStream.ensureStarted(display: display, excluded: excluded, exclusionIds: exclusions, width: nativeW, height: nativeH)
            warmStream.configureStreaming(
                displayId: selectedId,
                width: nativeW,
                height: nativeH,
                originX: originX,
                originY: originY,
                scaleFactor: scaleFactor,
                exclusions: exclusions,
                maxEdge: maxEdge,
                quality: quality,
                fps: fps
            )
            return ["ok": true]
        case "stopStream":
            warmStream.stopStreaming()
            return ["ok": true]
        case "validateExclusion":
            let exclusions = Set((p["excludedWindows"] as? [String] ?? []).compactMap(UInt32.init))
            guard !exclusions.isEmpty else { throw refused("Desktop indicator exclusion is unavailable") }
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            let excluded = content.windows.filter { exclusions.contains($0.windowID) }
            guard Set(excluded.map(\.windowID)) == exclusions else { throw refused("Cannot identify every desktop indicator window") }
            // Warm up SCStream proactively on single-display setups so first screenshot is instant.
            if content.displays.count == 1, let only = content.displays.first, let info = try? description(only.displayID) {
                let w = info["width"] as? Int ?? only.width
                let h = info["height"] as? Int ?? only.height
                try? await warmStream.ensureStarted(display: only, excluded: excluded, exclusionIds: exclusions, width: w, height: h)
            }
            return ["ok": true]
        case "capture":
            let capStart = milliseconds()
            let exclusions = Set((p["excludedWindows"] as? [String] ?? []).compactMap(UInt32.init))
            guard !exclusions.isEmpty else { throw refused("Desktop indicator exclusion is unavailable") }
            guard let selected = p["display"] as? [String: Any], let text = selected["displayId"] as? String,
                  let selectedId = UInt32(text), try displays().contains(selectedId) else {
                throw Refusal(code: "desktop-display-unavailable", detail: "The selected display is unavailable")
            }
            guard NSDictionary(dictionary: try description(selectedId)).isEqual(to: selected) else {
                throw Refusal(code: "desktop-stale-layout", detail: "Display geometry changed")
            }
            let format = (p["format"] as? String) ?? "png"
            let quality = (p["quality"] as? NSNumber)?.intValue ?? 78
            let maxEdge = (p["maxEdge"] as? NSNumber)?.intValue ?? 0
            let diffFrom = p["diffFrom"] as? String
            let diffMode = (p["diffMode"] as? String) ?? "auto"
            let includeWindows = (p["includeWindows"] as? Bool) ?? false
            var info = try description(selectedId)
            let nativeW = info["width"] as! Int
            let nativeH = info["height"] as! Int
            let cgImage: CGImage
            var tileGrid: (cols: Int, rows: Int, hashes: [UInt64])?
            if let (warmImg, _, warmTiles) = warmStream.snapshot(for: selectedId, exclusions: exclusions, width: nativeW, height: nativeH, minTimestampMs: lastMutatingInputMs, maxAgeMs: 250) {
                cgImage = warmImg
                tileGrid = warmTiles
            } else {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                let excluded = content.windows.filter { exclusions.contains($0.windowID) }
                guard Set(excluded.map(\.windowID)) == exclusions else { throw refused("Cannot identify every desktop indicator window") }
                guard let display = content.displays.first(where: { $0.displayID == selectedId }) else { throw refused("Display changed during capture") }
                try? await warmStream.ensureStarted(display: display, excluded: excluded, exclusionIds: exclusions, width: nativeW, height: nativeH)
                if let (warmImg, _, warmTiles) = warmStream.snapshot(for: selectedId, exclusions: exclusions, width: nativeW, height: nativeH, minTimestampMs: lastMutatingInputMs, maxAgeMs: 250) {
                    cgImage = warmImg
                    tileGrid = warmTiles
                } else {
                    let config = SCStreamConfiguration()
                    config.width = nativeW; config.height = nativeH; config.showsCursor = false; config.pixelFormat = kCVPixelFormatType_32BGRA
                    cgImage = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(display: display, excludingWindows: excluded), configuration: config)
                }
            }
            try ready()
            try checkLayout(p)
            let captureMs = milliseconds() &- capStart
            if includeWindows {
                let ws = try await windowState(["excludedWindows": p["excludedWindows"] as? [String] ?? [], "display": selected])
                if let wins = ws["windows"] { info["windows"] = wins }
                if let fm = ws["frontmost"] { info["frontmost"] = fm }
            }
            let encStart = milliseconds()
            var processed = cgImage
            if let region = p["region"] as? [String: Any],
               let rx = (region["x"] as? NSNumber)?.intValue,
               let ry = (region["y"] as? NSNumber)?.intValue,
               let rw = (region["width"] as? NSNumber)?.intValue,
               let rh = (region["height"] as? NSNumber)?.intValue {
                let rect = CGRect(x: rx, y: ry, width: rw, height: rh)
                guard let cropped = processed.cropping(to: rect) else {
                    throw refused("Failed to crop captured display region")
                }
                processed = cropped
                info["cropOffset"] = ["x": rx, "y": ry]
                info["cropWidth"] = rw
                info["cropHeight"] = rh
            } else {
                let grid = tileGrid ?? hashCGImageTiles(cgImage)
                if !grid.hashes.isEmpty {
                    let outcome = warmStream.recordAndDiff(
                        displayId: String(selectedId),
                        width: cgImage.width,
                        height: cgImage.height,
                        cols: grid.cols,
                        rows: grid.rows,
                        hashes: grid.hashes,
                        diffFrom: diffFrom,
                        diffMode: diffMode
                    )
                    switch outcome {
                    case .full(let fid):
                        info["frameId"] = fid
                    case .unchanged(let fid, let baseId):
                        info["frameId"] = fid
                        info["diffOf"] = baseId
                        info["unchanged"] = true
                        info["changedRatio"] = 0.0
                        info["captureMs"] = Int(captureMs)
                        info["encodeMs"] = 0
                        return [info]
                    case .cropped(let fid, let baseId, let rect, let ratio):
                        let cgRect = CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height)
                        if let cropped = processed.cropping(to: cgRect) {
                            processed = cropped
                            info["cropOffset"] = ["x": rect.x, "y": rect.y]
                            info["cropWidth"] = rect.width
                            info["cropHeight"] = rect.height
                            info["changedRect"] = ["x": rect.x, "y": rect.y, "width": rect.width, "height": rect.height]
                            info["changedRatio"] = ratio
                        }
                        info["frameId"] = fid
                        info["diffOf"] = baseId
                    case .fallback(let fid, let baseId, let reason, let rect, let ratio):
                        info["frameId"] = fid
                        if let baseId { info["diffOf"] = baseId }
                        info["diffFallback"] = reason
                        if let rect {
                            info["changedRect"] = ["x": rect.x, "y": rect.y, "width": rect.width, "height": rect.height]
                        }
                        if let ratio { info["changedRatio"] = ratio }
                    }
                }
            }
            if maxEdge > 0 {
                processed = downscaleImage(processed, maxEdge: maxEdge)
            }
            let (encoded, mimeType) = try encodeImage(processed, format: format, quality: quality)
            let encodeMs = milliseconds() &- encStart
            info["data"] = encoded.base64EncodedString()
            info["mimeType"] = mimeType
            info["imageWidth"] = processed.width
            info["imageHeight"] = processed.height
            info["captureMs"] = Int(captureMs)
            info["encodeMs"] = Int(encodeMs)
            return [info]
        case "waitForChange":
            let exclusions = Set((p["excludedWindows"] as? [String] ?? []).compactMap(UInt32.init))
            guard let selected = p["display"] as? [String: Any], let text = selected["displayId"] as? String,
                  let selectedId = UInt32(text) else { throw Refusal(code: "desktop-display-unavailable", detail: "The selected display is unavailable") }
            let timeoutMs = UInt64(max(50, min(5000, (p["timeoutMs"] as? NSNumber)?.intValue ?? 2000)))
            let settleMs = UInt64(max(0, min(2000, (p["settleMs"] as? NSNumber)?.intValue ?? 120)))
            if warmStream.currentHash(for: selectedId, exclusions: exclusions) == nil {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                let excluded = content.windows.filter { exclusions.contains($0.windowID) }
                if Set(excluded.map(\.windowID)) == exclusions,
                   let display = content.displays.first(where: { $0.displayID == selectedId }),
                   let info = try? description(selectedId) {
                    try? await warmStream.ensureStarted(display: display, excluded: excluded, exclusionIds: exclusions, width: info["width"] as! Int, height: info["height"] as! Int)
                }
            }
            let startMs = milliseconds()
            var initialHash = warmStream.currentHash(for: selectedId, exclusions: exclusions)
            var lastHash = initialHash
            var lastChangeMs = startMs
            var changed = false
            while milliseconds() &- startMs < timeoutMs {
                try checkNotCancelled(executed: true)
                try ready()
                if let current = warmStream.currentHash(for: selectedId, exclusions: exclusions) {
                    if initialHash == nil {
                        initialHash = current
                        lastHash = current
                        lastChangeMs = milliseconds()
                    } else if let initH = initialHash, current != initH {
                        changed = true
                    }
                    if lastHash != current {
                        lastHash = current
                        lastChangeMs = milliseconds()
                    } else if changed && milliseconds() &- lastChangeMs >= settleMs {
                        return ["changed": true, "settledMs": Int(milliseconds() &- startMs)]
                    }
                }
                try await Task.sleep(nanoseconds: 25_000_000)
            }
            return ["changed": changed, "settledMs": Int(milliseconds() &- startMs)]
        case "move":
            guard let d = p["display"] as? [String: Any], let x = p["x"] as? Double, let y = p["y"] as? Double else { throw refused("Invalid pointer coordinates") }
            try movePointer(d, x: x, y: y)
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "click":
            guard let d = p["display"] as? [String: Any], let x = p["x"] as? Double, let y = p["y"] as? Double else { throw refused("Invalid pointer coordinates") }
            let btn = p["button"] as? String ?? "left"
            let count = max(1, min(2, (p["clickCount"] as? NSNumber)?.intValue ?? 1))
            let targetPid = (p["targetPid"] as? NSNumber)?.int32Value
            try await checkTargetPid(targetPid, executed: false)
            try checkNotCancelled(executed: false)
            defer { releaseInput() }
            try movePointer(d, x: x, y: y)
            for i in 1...count {
                try checkNotCancelled(executed: i > 1)
                try button(btn, true, Int64(i))
                try button(btn, false, Int64(i))
            }
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "drag":
            guard let d = p["display"] as? [String: Any],
                  let from = p["from"] as? [String: Any], let fx = from["x"] as? Double, let fy = from["y"] as? Double,
                  let to = p["to"] as? [String: Any], let tx = to["x"] as? Double, let ty = to["y"] as? Double else { throw refused("Invalid drag coordinates") }
            let steps = max(2, min(30, (p["steps"] as? NSNumber)?.intValue ?? 12))
            let targetPid = (p["targetPid"] as? NSNumber)?.int32Value
            try await checkTargetPid(targetPid, executed: false)
            try checkNotCancelled(executed: false)
            defer { releaseInput() }
            try movePointer(d, x: fx, y: fy)
            try button("left", true, 1)
            for i in 1...steps {
                try checkNotCancelled(executed: true)
                try ready()
                let t = Double(i) / Double(steps)
                try movePointer(d, x: fx + (tx - fx) * t, y: fy + (ty - fy) * t)
                try await Task.sleep(nanoseconds: 4_000_000)
            }
            try button("left", false, 1)
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "button":
            try button(p["button"] as? String ?? "left", p["down"] as? Bool == true, (p["clickCount"] as? NSNumber)?.int64Value ?? 1)
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "validateKey": _ = try mapping(p["key"] as? String ?? "")
        case "key":
            try key(mapping(p["key"] as? String ?? ""), p["down"] as? Bool == true)
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "keypress":
            let keyName = p["key"] as? String ?? ""
            let modifiers = p["modifiers"] as? [String] ?? []
            let keyCode = try mapping(keyName)
            let modCodes = try modifiers.map { try mapping($0) }
            let targetPid = (p["targetPid"] as? NSNumber)?.int32Value
            try await checkTargetPid(targetPid, executed: false)
            try checkNotCancelled(executed: false)
            defer { releaseInput() }
            for mc in modCodes { try key(mc, true) }
            if !modCodes.isEmpty { try await checkTargetPid(targetPid, executed: true) }
            try checkNotCancelled(executed: !modCodes.isEmpty)
            try key(keyCode, true)
            try key(keyCode, false)
            for mc in modCodes.reversed() { try key(mc, false) }
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "text":
            guard let text = p["text"] as? String, text.unicodeScalars.count == 1,
                  let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else { throw refused("Invalid Unicode input") }
            let utf16 = Array(text.utf16)
            down.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
            up.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
            down.post(tap: .cghidEventTap); up.post(tap: .cghidEventTap)
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "typeText":
            guard let text = p["text"] as? String else { throw refused("Invalid Unicode input") }
            let targetPid = (p["targetPid"] as? NSNumber)?.int32Value
            let scalars = Array(text.unicodeScalars)
            var idx = 0
            var injected = false
            defer {
                if injected {
                    lastMutatingInputMs = milliseconds()
                    warmStream.noteMutation()
                }
            }
            while idx < scalars.count {
                try checkNotCancelled(executed: injected)
                try ready()
                try await checkTargetPid(targetPid, executed: injected)
                var chunk = [UniChar]()
                while idx < scalars.count {
                    let units = Array(String(scalars[idx]).utf16)
                    if !chunk.isEmpty && chunk.count + units.count > 16 { break }
                    chunk.append(contentsOf: units)
                    idx += 1
                }
                guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
                      let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else {
                    throw refused("Cannot create native Unicode key event")
                }
                down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
                up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
                down.post(tap: .cghidEventTap)
                up.post(tap: .cghidEventTap)
                injected = true
            }
        case "scroll":
            let x = p["deltaX"] as? Double ?? 0, y = p["deltaY"] as? Double ?? 0
            guard abs(x) <= Double(Int32.max), abs(y) <= Double(Int32.max), let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: 0, wheel2: 0, wheel3: 0) else { throw refused("Scroll delta is unsupported") }
            event.setDoubleValueField(.scrollWheelEventPointDeltaAxis1, value: -y)
            event.setDoubleValueField(.scrollWheelEventPointDeltaAxis2, value: -x)
            event.post(tap: .cghidEventTap)
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "uiTree":
            return try await buildUiTree(p)
        case "clickElement":
            guard let eid = p["elementId"] as? String, let entry = axElements[eid] else {
                throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
            }
            let targetPid = (p["targetPid"] as? NSNumber)?.int32Value
            if let tp = targetPid, entry.pid != tp {
                throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
            }
            try await checkTargetPid(targetPid ?? entry.pid, executed: false)
            try checkNotCancelled(executed: false)
            if AXUIElementPerformAction(entry.element, kAXPressAction as CFString) == .success {
                lastMutatingInputMs = milliseconds()
                warmStream.noteMutation()
                return ["ok": true, "method": "ax"]
            }
            guard let bounds = axBounds(entry.element) else {
                throw Refusal(code: "desktop-execution-failed", detail: "Element cannot be pressed and has no bounds", execution: "not_started")
            }
            try checkNotCancelled(executed: false)
            try await checkTargetPid(targetPid ?? entry.pid, executed: false)
            defer { releaseInput() }
            position = CGPoint(x: bounds.midX, y: bounds.midY)
            if let moveEv = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: position, mouseButton: .left) {
                moveEv.flags = flags; moveEv.post(tap: .cghidEventTap)
            }
            try button("left", true, 1)
            try button("left", false, 1)
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
            return ["ok": true, "method": "coordinate"]
        case "setValue":
            guard let eid = p["elementId"] as? String, let val = p["value"] as? String, let entry = axElements[eid] else {
                throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
            }
            let targetPid = (p["targetPid"] as? NSNumber)?.int32Value
            if let tp = targetPid, entry.pid != tp {
                throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
            }
            try await checkTargetPid(targetPid ?? entry.pid, executed: false)
            try checkNotCancelled(executed: false)
            let err = AXUIElementSetAttributeValue(entry.element, kAXValueAttribute as CFString, val as CFString)
            guard err == .success else {
                throw Refusal(code: "desktop-execution-failed", detail: "Element value is not directly settable via accessibility", execution: "not_started")
            }
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        case "pressMenu":
            guard let path = p["path"] as? [String], !path.isEmpty else { throw refused("Missing menu path") }
            let targetPid = (p["targetPid"] as? NSNumber)?.int32Value
            let pid: pid_t
            if let tp = targetPid {
                try await checkTargetPid(tp, executed: false)
                pid = tp
            } else if let front = await frontmostPid() {
                pid = front
            } else {
                throw Refusal(code: "desktop-target-mismatch", detail: targetDetail, reason: "window_unavailable")
            }
            let appEl = application(pid)
            guard let menuBarObj = axAttr(appEl, kAXMenuBarAttribute),
                  CFGetTypeID(menuBarObj) == AXUIElementGetTypeID() else {
                throw Refusal(code: "desktop-execution-failed", detail: "Application menu bar is unavailable", execution: "not_started")
            }
            var container = unsafeBitCast(menuBarObj, to: AXUIElement.self)
            var matched: AXUIElement?
            for segment in path {
                let needle = segment.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                guard let children = axAttr(container, kAXChildrenAttribute) as? [AXUIElement] else {
                    throw Refusal(code: "desktop-execution-failed", detail: "Menu item '\(segment)' not found", execution: "not_started")
                }
                guard let found = children.first(where: {
                    let t = (axAttr($0, kAXTitleAttribute) as? String)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
                    return t == needle
                }) else {
                    throw Refusal(code: "desktop-execution-failed", detail: "Menu item '\(segment)' not found", execution: "not_started")
                }
                matched = found
                if let sub = axAttr(found, kAXChildrenAttribute) as? [AXUIElement], let menu = sub.first {
                    container = menu
                }
            }
            guard let leaf = matched, AXUIElementPerformAction(leaf, kAXPressAction as CFString) == .success else {
                throw Refusal(code: "desktop-execution-failed", detail: "Menu item could not be triggered", execution: "not_started")
            }
            lastMutatingInputMs = milliseconds()
            warmStream.noteMutation()
        default: throw refused("Unknown helper operation")
        }
        return ["ok": true]
    }
}

signal(SIGPIPE, SIG_IGN)
CGDisplayRegisterReconfigurationCallback(displayReconfigCallback, nil)
DispatchQueue.main.async {
    if let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier {
        sharedState.setFrontmostPid(pid)
    }
    NSWorkspace.shared.notificationCenter.addObserver(
        forName: NSWorkspace.didActivateApplicationNotification,
        object: nil,
        queue: .main
    ) { note in
        if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication {
            sharedState.setFrontmostPid(app.processIdentifier)
        }
    }
}

if #available(macOS 14.0, *) {
    let desktop = Desktop()
    Task.detached {
        while true { try? await Task.sleep(nanoseconds: 500_000_000); await desktop.watchdog() }
    }
    var queueContinuation: AsyncStream<(String, UInt64)?>.Continuation!
    let commandStream = AsyncStream<(String, UInt64)?> { continuation in
        queueContinuation = continuation
    }
    // Dedicated reader processes out-of-band `cancel` immediately without blocking on actor work.
    DispatchQueue(label: "intent.desktop.stdin", qos: .userInteractive).async {
        while let line = readLine() {
            if line.contains("\"cancel\""),
               let data = line.data(using: .utf8),
               let p = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               (p["operation"] as? String) == "cancel" {
                sharedState.bumpCancel()
                continue
            }
            queueContinuation.yield((line, sharedState.cancelEpoch()))
        }
        sharedState.bumpCancel()
        queueContinuation.yield(nil)
        queueContinuation.finish()
    }
    Task.detached {
        for await maybeItem in commandStream {
            guard let (line, epoch) = maybeItem else { break }
            var id: Any = 0
            let reply: [String: Any]
            do {
                guard let p = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { throw refused("Invalid helper request") }
                id = p["id"] ?? 0
                reply = ["id": id, "result": try await desktop.run(p, commandEpoch: epoch)]
            } catch {
                await desktop.releaseInput()
                let failure = error as? Refusal ?? Refusal(code: "desktop-execution-failed", detail: "The native macOS operation failed", execution: "unknown")
                var detail: [String: Any] = ["code": failure.code, "detail": failure.detail, "execution": failure.execution]
                if let reason = failure.reason { detail["reason"] = reason }
                reply = ["id": id, "error": detail]
            }
            if !writeStdoutLine(reply) { await desktop.release(); exit(0) }
        }
        await desktop.release(); exit(0)
    }
    RunLoop.main.run()
} else {
    while let line = readLine() {
        let p = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any]
        let reply: [String: Any] = ["id": p?["id"] ?? 0, "error": ["code":"desktop-unsupported", "detail":"Desktop control requires macOS 14 or newer", "execution":"not_started"]]
        if let data = try? JSONSerialization.data(withJSONObject: reply) { FileHandle.standardOutput.write(data); FileHandle.standardOutput.write(Data([10])) }
    }
}
