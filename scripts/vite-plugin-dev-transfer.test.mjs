// @vitest-environment node
import http from 'node:http';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'vite';
import {
  SOURCEMAP_PATH,
  devTransferMiddleware,
  devTransferPlugin,
} from './vite-plugin-dev-transfer.mjs';

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

const bigText = `export const value = ${JSON.stringify('module text '.repeat(4000))};\n`;

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      cleanups.push(() => new Promise((done) => server.close(() => done())));
      resolve(server.address().port);
    });
  });
}

/** Serve `handler` behind the middleware; `next()` falls through to a 404. */
async function serveBehindMiddleware(handler, options) {
  const middleware = devTransferMiddleware(options);
  const server = http.createServer((request, response) => {
    middleware(request, response, () => handler(request, response));
  });
  return listen(server);
}

/** Raw HTTP request (no automatic decoding) returning status, headers and body bytes. */
function request(port, pathname, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method, headers },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const gzipHeaders = { 'accept-encoding': 'gzip, deflate, br' };
// Split so Vite does not read this test file's own source map from the literal.
const MAP_COMMENT = ['//#', 'sourceMappingURL='].join(' ');

function sendJs(body = bigText, extraHeaders = {}) {
  return (_request, response) => {
    response.statusCode = 200;
    response.setHeader('Content-Type', 'text/javascript');
    response.setHeader('Content-Length', Buffer.byteLength(body));
    for (const [name, value] of Object.entries(extraHeaders)) response.setHeader(name, value);
    response.end(body);
  };
}

describe('devTransferMiddleware', () => {
  it('gzips a text body and replaces the uncompressed Content-Length', async () => {
    const port = await serveBehindMiddleware(sendJs());
    const response = await request(port, '/a.js', { headers: gzipHeaders });

    expect(response.headers['content-encoding']).toBe('gzip');
    expect(response.headers.vary).toMatch(/accept-encoding/i);
    expect(Number(response.headers['content-length'])).toBe(response.body.length);
    expect(response.body.length).toBeLessThan(Buffer.byteLength(bigText) / 4);
    expect(gunzipSync(response.body).toString()).toBe(bigText);
  });

  it('keeps an existing Vary value when it adds Accept-Encoding', async () => {
    const port = await serveBehindMiddleware(sendJs(bigText, { Vary: 'Origin' }));
    const response = await request(port, '/a.js', { headers: gzipHeaders });

    expect(response.headers.vary).toBe('Origin, Accept-Encoding');
  });

  it.each([
    ['no Accept-Encoding', {}],
    ['gzip refused with q=0', { 'accept-encoding': 'gzip;q=0, br' }],
  ])('sends the identity body when the client accepts no gzip (%s)', async (_label, headers) => {
    const port = await serveBehindMiddleware(sendJs());
    const response = await request(port, '/a.js', { headers });

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.toString()).toBe(bigText);
  });

  it('leaves bodies below the threshold alone', async () => {
    const port = await serveBehindMiddleware(sendJs('export {};\n'));
    const response = await request(port, '/a.js', { headers: gzipHeaders });

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.toString()).toBe('export {};\n');
  });

  it('does not re-encode a body that already has a Content-Encoding', async () => {
    const encoded = gzipSync(bigText);
    const port = await serveBehindMiddleware((_request, response) => {
      response.setHeader('Content-Type', 'text/javascript');
      response.setHeader('Content-Encoding', 'gzip');
      response.end(encoded);
    });
    const response = await request(port, '/a.js', { headers: gzipHeaders });

    expect(gunzipSync(response.body).toString()).toBe(bigText);
  });

  it('honours Cache-Control: no-transform', async () => {
    const port = await serveBehindMiddleware(sendJs(bigText, { 'Cache-Control': 'no-transform' }));
    const response = await request(port, '/a.js', { headers: gzipHeaders });

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.toString()).toBe(bigText);
  });

  it('skips binary content types', async () => {
    const font = Buffer.alloc(8192, 7);
    const port = await serveBehindMiddleware((_request, response) => {
      response.setHeader('Content-Type', 'font/woff2');
      response.end(font);
    });
    const response = await request(port, '/a.woff2', { headers: gzipHeaders });

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.equals(font)).toBe(true);
  });

  it('skips non-200 responses', async () => {
    const port = await serveBehindMiddleware((_request, response) => {
      response.statusCode = 404;
      response.setHeader('Content-Type', 'text/html');
      response.end(bigText);
    });
    const response = await request(port, '/missing', { headers: gzipHeaders });

    expect(response.status).toBe(404);
    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.toString()).toBe(bigText);
  });

  it('passes streamed responses through unchanged', async () => {
    const port = await serveBehindMiddleware((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/javascript' });
      response.write(bigText.slice(0, 100));
      response.end(bigText.slice(100));
    });
    const response = await request(port, '/stream.js', { headers: gzipHeaders });

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.toString()).toBe(bigText);
  });

  it('passes a body through when writeHead already sent the headers', async () => {
    const port = await serveBehindMiddleware((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/javascript' });
      response.end(bigText);
    });
    const response = await request(port, '/head-first.js', { headers: gzipHeaders });

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.toString()).toBe(bigText);
  });

  it('decodes string bodies with their encoding and still runs the end callback', async () => {
    let callbackRan = false;
    const base64 = Buffer.from(bigText).toString('base64');
    const port = await serveBehindMiddleware((_request, response) => {
      response.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      response.end(base64, 'base64', () => {
        callbackRan = true;
      });
    });
    const response = await request(port, '/b.js', { headers: gzipHeaders });

    expect(gunzipSync(response.body).toString()).toBe(bigText);
    await expect.poll(() => callbackRan).toBe(true);
  });

  it('answers HEAD without a body', async () => {
    const port = await serveBehindMiddleware(sendJs());
    const response = await request(port, '/a.js', { method: 'HEAD', headers: gzipHeaders });

    expect(response.status).toBe(200);
    expect(response.body.length).toBe(0);
  });
});

describe('external source maps', () => {
  const map = { version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA' };
  const inlineMap = `${MAP_COMMENT}data:application/json;base64,${Buffer.from(
    JSON.stringify(map),
  ).toString('base64')}`;
  const moduleWithMap = `${bigText}${inlineMap}`;

  async function serveModule(body, contentType = 'text/javascript') {
    return serveBehindMiddleware((_request, response) => {
      response.setHeader('Content-Type', contentType);
      response.end(body);
    });
  }

  it('moves an inline map behind a URL that serves the same map', async () => {
    const port = await serveModule(moduleWithMap);
    const response = await request(port, '/src/a.ts?v=1', { headers: gzipHeaders });
    const text = gunzipSync(response.body).toString();

    expect(text).not.toContain('data:application/json');
    expect(text.startsWith(bigText)).toBe(true);
    const mapUrl = text.slice(bigText.length).match(/^\/\/# sourceMappingURL=(\S+)$/)?.[1];
    expect(mapUrl?.startsWith(`${SOURCEMAP_PATH}?`)).toBe(true);

    const mapResponse = await request(port, mapUrl);
    expect(mapResponse.status).toBe(200);
    expect(mapResponse.headers['content-type']).toMatch(/application\/json/);
    // Served from another path, the map must still resolve its sources next to the module.
    expect(JSON.parse(mapResponse.body.toString())).toEqual({ ...map, sourceRoot: '/src/' });
  });

  it('moves the map for clients without gzip too', async () => {
    const port = await serveModule(moduleWithMap);
    const response = await request(port, '/src/a.ts');

    expect(response.headers['content-encoding']).toBeUndefined();
    expect(response.body.toString()).not.toContain('data:application/json');
    expect(Number(response.headers['content-length'])).toBe(response.body.length);
  });

  it('answers 404 for a map it does not hold', async () => {
    const port = await serveModule(moduleWithMap);
    const response = await request(port, `${SOURCEMAP_PATH}?url=%2Fnever-served.js`);

    expect(response.status).toBe(404);
  });

  it('leaves a data URL that is not the trailing map comment alone', async () => {
    const body = `const s = "${inlineMap}";\n${bigText}`;
    const port = await serveModule(body);
    const response = await request(port, '/src/b.ts', { headers: gzipHeaders });

    expect(gunzipSync(response.body).toString()).toBe(body);
  });

  it('keeps maps in non-JavaScript responses', async () => {
    const css = `body{color:red}\n/*# ${MAP_COMMENT.slice(4)}data:application/json;base64,e30= */`;
    const port = await serveModule(css.padStart(2048, ' '), 'text/css');
    const response = await request(port, '/a.css');

    expect(response.body.toString()).toContain('data:application/json');
  });

  /** Like Vite's transform middleware: 304 when the client's ETag matches the code. */
  function etagServer(options) {
    const etag = 'W/"same-code"';
    let downstreamSaw;
    const portPromise = serveBehindMiddleware((request, response) => {
      downstreamSaw = request.headers['if-none-match'];
      if (request.headers['if-none-match'] === etag) {
        response.statusCode = 304;
        response.end();
        return;
      }
      response.setHeader('Content-Type', 'text/javascript');
      response.setHeader('ETag', etag);
      response.end(moduleWithMap);
    }, options);
    return { etag, portPromise, downstreamSaw: () => downstreamSaw };
  }

  it('answers a revalidation in full when it no longer holds the map, as after a restart', async () => {
    const { etag, portPromise } = etagServer();
    const port = await portPromise;
    const revalidated = await request(port, '/src/a.ts', { headers: { 'if-none-match': etag } });
    const mapUrl = revalidated.body.toString().match(/\/\/# sourceMappingURL=(\S+)$/)?.[1];

    expect(revalidated.status).toBe(200);
    expect((await request(port, mapUrl)).status).toBe(200);
  });

  it('answers a revalidation in full once the store has evicted that map', async () => {
    const { etag, portPromise } = etagServer({ maxSourcemapBytes: 1 });
    const port = await portPromise;
    await request(port, '/src/a.ts');
    await request(port, '/src/b.ts');

    const revalidated = await request(port, '/src/a.ts', { headers: { 'if-none-match': etag } });
    expect(revalidated.status).toBe(200);
  });

  it('keeps revalidation for modules it has already served in this process', async () => {
    const { etag, portPromise, downstreamSaw } = etagServer();
    const port = await portPromise;
    await request(port, '/src/a.ts');

    const revalidated = await request(port, '/src/a.ts', { headers: { 'if-none-match': etag } });
    expect(revalidated.status).toBe(304);
    expect(downstreamSaw()).toBe(etag);
  });

  it('keeps revalidation for served responses that carried no inline map', async () => {
    const etag = 'W/"css"';
    const port = await serveBehindMiddleware((request, response) => {
      if (request.headers['if-none-match'] === etag) {
        response.statusCode = 304;
        response.end();
        return;
      }
      response.setHeader('Content-Type', 'text/css');
      response.end('body{color:red}');
    });
    await request(port, '/a.css');

    expect((await request(port, '/a.css', { headers: { 'if-none-match': etag } })).status).toBe(
      304,
    );
  });

  it('does not rewrite the maps when disabled', async () => {
    const port = await serveBehindMiddleware(sendJs(moduleWithMap), {
      externalSourcemaps: false,
    });
    const response = await request(port, '/src/a.ts', { headers: gzipHeaders });

    expect(gunzipSync(response.body).toString()).toBe(moduleWithMap);
  });
});

describe('devTransferPlugin', () => {
  it('serves Vite-transformed modules gzipped with their maps behind a URL', async () => {
    const root = await mkdtemp(path.join(await realpath(tmpdir()), 'dev-transfer-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    await writeFile(
      path.join(root, 'index.html'),
      '<script type="module" src="/typed.ts"></script>',
    );
    await writeFile(path.join(root, 'typed.ts'), `${bigText}export const n: number = 1;\n`);
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [devTransferPlugin()],
      server: { host: '127.0.0.1', port: 0, ws: false },
      optimizeDeps: { noDiscovery: true },
    });
    cleanups.push(() => server.close());
    await server.listen();
    const { port } = server.httpServer.address();

    const response = await request(port, '/typed.ts', { headers: gzipHeaders });
    const text = gunzipSync(response.body).toString();
    const mapUrl = text.match(/\/\/# sourceMappingURL=(\S+)\s*$/)?.[1];
    const mapResponse = await request(port, mapUrl);

    expect(response.headers['content-encoding']).toBe('gzip');
    expect(text).not.toContain('data:application/json');
    expect(JSON.parse(mapResponse.body.toString()).sources).toContain('typed.ts');
  });

  it('compresses modules that Vite transforms', async () => {
    const root = await mkdtemp(path.join(await realpath(tmpdir()), 'dev-transfer-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    await writeFile(path.join(root, 'index.html'), '<script type="module" src="/big.js"></script>');
    await writeFile(path.join(root, 'big.js'), bigText);
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [devTransferPlugin()],
      server: { host: '127.0.0.1', port: 0, ws: false },
      optimizeDeps: { noDiscovery: true },
    });
    cleanups.push(() => server.close());
    await server.listen();
    const { port } = server.httpServer.address();

    const compressed = await request(port, '/big.js', { headers: gzipHeaders });
    const identity = await request(port, '/big.js');

    expect(compressed.status).toBe(200);
    expect(compressed.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(compressed.body).toString()).toBe(identity.body.toString());
    expect(identity.body.toString()).toContain('module text');
  });
});
