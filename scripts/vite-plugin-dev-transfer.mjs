// Cheaper responses for the web dev server. The browser sandboxes are opened
// through the client tunnel, where a cold page load (~4,300 unbundled modules,
// ~165 MB identity-encoded, half of it inline source maps) took over ten
// minutes and looked like a stuck splash.
//
// 1. Each JS module's trailing inline source map moves behind
//    SOURCEMAP_PATH, which DevTools fetches only while it is open.
// 2. Whole text bodies are gzipped for clients that accept it.
//
// Only whole bodies handed to `res.end(body)` are touched: that is how Vite's
// transform and HTML middlewares answer. Streamed responses (sirv static
// files, anything that calls `write`) and responses whose headers are already
// sent pass through unchanged.
//
// Vite's ETag ignores the inline map, so after a restart (or once a map is
// evicted) it would answer a revalidation with 304 and the browser would keep
// a copy whose map URL this process cannot serve. A conditional request for a
// URL this process has not answered in full therefore loses If-None-Match.
import zlib from 'node:zlib';

export const SOURCEMAP_PATH = '/__intent_dev_sourcemap';

const COMPRESSIBLE_TYPE =
  /^(?:text\/|application\/(?:javascript|x-javascript|json|xml|[\w.-]+\+(?:json|xml))|image\/svg\+xml)/i;
const JAVASCRIPT_TYPE = /^(?:text|application)\/(?:x-)?javascript\b/i;
const INLINE_MAP =
  /\n\/\/# sourceMappingURL=data:application\/json;(?:charset=utf-8;)?base64,([A-Za-z0-9+/]+=*)\s*$/;
const DEFAULT_THRESHOLD_BYTES = 1024;
const DEFAULT_LEVEL = 6;
const DEFAULT_MAP_STORE_BYTES = 256 * 1024 * 1024;
const MAX_ANSWERED_URLS = 50_000;

function acceptsGzip(header) {
  if (typeof header !== 'string') return false;
  let accepted = false;
  for (const part of header.split(',')) {
    const [token, ...params] = part.trim().toLowerCase().split(';');
    if (token !== 'gzip' && token !== '*') continue;
    const q = params.map((param) => param.trim()).find((param) => param.startsWith('q='));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    if (token === 'gzip') return weight > 0;
    accepted = weight > 0;
  }
  return accepted;
}

function contentType(response) {
  return String(response.getHeader('Content-Type') ?? '');
}

function shouldCompress(response, body, threshold) {
  if (body.length < threshold || response.getHeader('Content-Encoding')) return false;
  if (/\bno-transform\b/i.test(String(response.getHeader('Cache-Control') ?? ''))) return false;
  return COMPRESSIBLE_TYPE.test(contentType(response));
}

function appendVary(response) {
  const current = response.getHeader('Vary');
  const values = (Array.isArray(current) ? current.join(',') : String(current ?? ''))
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (values.some((value) => value === '*' || value.toLowerCase() === 'accept-encoding')) return;
  response.setHeader('Vary', [...values, 'Accept-Encoding'].join(', '));
}

function toBuffer(chunk, encoding) {
  if (Buffer.isBuffer(chunk)) return chunk;
  if (chunk instanceof Uint8Array) return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length);
  if (typeof chunk === 'string') {
    return Buffer.from(chunk, typeof encoding === 'string' ? encoding : 'utf8');
  }
  return null;
}

/** Insertion-ordered store of base64 maps keyed by module URL, bounded by total size. */
function createMapStore(maxBytes) {
  const maps = new Map();
  let bytes = 0;
  return {
    get: (url) => maps.get(url),
    has: (url) => maps.has(url),
    set(url, base64) {
      const previous = maps.get(url);
      if (previous !== undefined) {
        bytes -= previous.length;
        maps.delete(url);
      }
      maps.set(url, base64);
      bytes += base64.length;
      for (const [oldest, value] of maps) {
        if (bytes <= maxBytes || oldest === url) break;
        maps.delete(oldest);
        bytes -= value.length;
      }
    },
  };
}

function externalizeSourcemap(body, moduleUrl, store) {
  const text = body.toString('utf8');
  const match = INLINE_MAP.exec(text);
  if (!match) return body;
  store.set(moduleUrl, match[1]);
  const reference = `${SOURCEMAP_PATH}?url=${encodeURIComponent(moduleUrl)}`;
  return Buffer.from(`${text.slice(0, match.index)}\n//# sourceMappingURL=${reference}`);
}

/** The stored map, with `sourceRoot` set so its sources still resolve next to the module. */
function serveSourcemap(request, response, store) {
  const moduleUrl = new URL(request.url, 'http://dev.invalid').searchParams.get('url');
  const base64 = moduleUrl ? store.get(moduleUrl) : undefined;
  if (base64 === undefined) {
    response.statusCode = 404;
    response.end();
    return;
  }
  const map = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
  const moduleLocation = new URL(moduleUrl, 'http://dev.invalid');
  map.sourceRoot = new URL(map.sourceRoot || './', moduleLocation).pathname;
  response.statusCode = 200;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(map));
}

/** Connect middleware; see the file header. */
export function devTransferMiddleware({
  threshold = DEFAULT_THRESHOLD_BYTES,
  level = DEFAULT_LEVEL,
  externalSourcemaps = true,
  maxSourcemapBytes = DEFAULT_MAP_STORE_BYTES,
} = {}) {
  const store = createMapStore(maxSourcemapBytes);
  // URLs answered in full without an inline map, so their cached copies are safe.
  const answeredWithoutMap = new Set();
  const recordAnswered = (url, externalized) => {
    if (externalized) {
      answeredWithoutMap.delete(url);
      return;
    }
    if (answeredWithoutMap.size >= MAX_ANSWERED_URLS) answeredWithoutMap.clear();
    answeredWithoutMap.add(url);
  };
  return (request, response, next) => {
    const method = request.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') return next();
    const moduleUrl = request.url ?? '/';
    if (externalSourcemaps && moduleUrl.split('?')[0] === SOURCEMAP_PATH) {
      serveSourcemap(request, response, store);
      return;
    }
    if (externalSourcemaps && !store.has(moduleUrl) && !answeredWithoutMap.has(moduleUrl)) {
      delete request.headers['if-none-match'];
    }
    const gzip = acceptsGzip(request.headers['accept-encoding']);
    if (!gzip && !externalSourcemaps) return next();

    const originalWrite = response.write;
    const originalEnd = response.end;
    const restore = () => {
      response.write = originalWrite;
      response.end = originalEnd;
    };

    response.write = function write(...args) {
      restore();
      if (externalSourcemaps && response.statusCode === 200) recordAnswered(moduleUrl, false);
      return originalWrite.apply(this, args);
    };

    response.end = function end(chunk, encoding, callback) {
      restore();
      if (typeof chunk === 'function') return originalEnd.call(this, chunk);
      if (typeof encoding === 'function') {
        callback = encoding;
        encoding = undefined;
      }
      const original = toBuffer(chunk, encoding);
      if (!original || response.headersSent || response.statusCode !== 200) {
        return originalEnd.call(this, chunk, encoding, callback);
      }
      const body =
        externalSourcemaps && JAVASCRIPT_TYPE.test(contentType(response))
          ? externalizeSourcemap(original, moduleUrl, store)
          : original;
      if (externalSourcemaps) recordAnswered(moduleUrl, body !== original);
      if (!gzip || !shouldCompress(response, body, threshold)) {
        if (body === original) return originalEnd.call(this, chunk, encoding, callback);
        response.setHeader('Content-Length', body.length);
        return originalEnd.call(this, body, callback);
      }
      zlib.gzip(body, { level }, (error, compressed) => {
        if (response.destroyed) return;
        if (error || response.headersSent) {
          if (!response.headersSent) response.setHeader('Content-Length', body.length);
          originalEnd.call(response, body, callback);
          return;
        }
        response.setHeader('Content-Encoding', 'gzip');
        response.setHeader('Content-Length', compressed.length);
        appendVary(response);
        if (method === 'HEAD') originalEnd.call(response, callback);
        else originalEnd.call(response, compressed, callback);
      });
      return this;
    };

    next();
  };
}

/** Serve-only Vite plugin; its middleware runs before Vite's own, so it wraps them. */
export function devTransferPlugin(options) {
  return {
    name: 'intent-dev-transfer',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(devTransferMiddleware(options));
    },
  };
}
