// Stand-in intentd: answers file.readChunk from disk in its own process.
import { open } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const [socketPath, root] = process.argv.slice(2);

async function answer(method, params) {
  if (method !== 'file.readChunk') return {};
  const file = await open(join(root, params.path));
  try {
    const { size } = await file.stat();
    const buffer = Buffer.alloc(Math.max(0, Math.min(params.length, size - params.offset)));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, params.offset);
    return { content: buffer.toString('base64', 0, bytesRead), bytesRead, size };
  } finally {
    await file.close();
  }
}

createServer((socket) => {
  socket.on('error', () => {});
  const lines = createInterface({ input: socket });
  lines.on('error', () => {});
  lines.on('line', async (line) => {
    const { id, method, params } = JSON.parse(line);
    const reply = await answer(method, params).then(
      (result) => ({ result }),
      (error) => ({ error: { code: -32603, message: String(error) } }),
    );
    if (!socket.destroyed) socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...reply })}\n`);
  });
}).listen(socketPath, () => console.log('ready'));
