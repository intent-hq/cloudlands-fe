const { app, BrowserWindow, protocol } = require('electron');
const net = require('node:net');

const [profile, bundle, socketPath, packetBytes, pageUrl] = process.argv.slice(2);
process.on('unhandledRejection', (error) => {
  require('node:fs').writeSync(2, `${error?.stack ?? error}\n`);
  app.exit(1);
});
app.setPath('userData', profile);
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'workspace-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const blank = () => ({
  maxBlockMs: 0,
  maxRpcMs: 0,
  rpcCount: 0,
  peakRssMb: 0,
  bulkMb: 0,
  bulkReads: 0,
  largestReadKb: 0,
  bulkOnMainConnection: 0,
});
let metrics = blank();
let mainSocket;
let pendingPing = null;

const emit = net.Socket.prototype.emit;
const write = net.Socket.prototype.write;
const connect = net.Socket.prototype.connect;
const daemonSockets = new WeakSet();
net.Socket.prototype.connect = function (...args) {
  if (JSON.stringify(args).includes(JSON.stringify(socketPath))) {
    daemonSockets.add(this);
    mainSocket ??= this;
  }
  return connect.apply(this, args);
};
net.Socket.prototype.emit = function (event, data, ...rest) {
  if (event !== 'data' || !daemonSockets.has(this) || !Buffer.isBuffer(data)) {
    return emit.call(this, event, data, ...rest);
  }
  const size = Number(packetBytes);
  for (let offset = 0; offset < data.length; offset += size) {
    emit.call(this, 'data', data.subarray(offset, offset + size));
  }
  return true;
};
net.Socket.prototype.write = function (data, ...rest) {
  if (daemonSockets.has(this) && String(data).includes('"file.readChunk"')) {
    const { length } = JSON.parse(String(data)).params;
    metrics.bulkReads += 1;
    metrics.bulkMb += length / 1048576;
    metrics.largestReadKb = Math.max(metrics.largestReadKb, length / 1024);
    if (this === mainSocket) metrics.bulkOnMainConnection += 1;
  }
  return write.call(this, data, ...rest);
};

app.whenReady().then(async () => {
  const { JsonRpcClient, setupWorkspaceFileProtocolHandler } = require(bundle);
  const client = new JsonRpcClient({ config: { transport: 'uds', socketPath } });
  client.on('error', () => {});
  client.start();
  globalThis.torture = {
    client,
    reset() {
      metrics = blank();
    },
    metrics() {
      const waiting = pendingPing === null ? 0 : performance.now() - pendingPing;
      return Object.fromEntries(
        Object.entries({ ...metrics, maxRpcMs: Math.max(metrics.maxRpcMs, waiting) }).map(
          ([key, value]) => [key, Math.round(value * 10) / 10],
        ),
      );
    },
  };
  let lastTick = performance.now();
  setInterval(() => {
    const now = performance.now();
    metrics.maxBlockMs = Math.max(metrics.maxBlockMs, now - lastTick - 10);
    lastTick = now;
    metrics.peakRssMb = Math.max(metrics.peakRssMb, process.memoryUsage.rss() / 1048576);
  }, 10);
  setInterval(() => {
    if (pendingPing !== null) return;
    const started = performance.now();
    pendingPing = started;
    void client.request('desktop.getState', {}).finally(() => {
      metrics.maxRpcMs = Math.max(metrics.maxRpcMs, performance.now() - started);
      metrics.rpcCount += 1;
      pendingPing = null;
    });
  }, 50);
  setupWorkspaceFileProtocolHandler();
  const window = new BrowserWindow({
    show: false,
    width: 1180,
    height: 460,
    webPreferences: { sandbox: true, backgroundThrottling: false },
  });
  await window.loadURL(pageUrl);
});
