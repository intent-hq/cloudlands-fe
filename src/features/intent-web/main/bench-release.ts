// Only a validated owner/repo pair can vary. Never forward credentials or headers.
export function validViewRepository(slug: string) {
  return /^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(slug);
}
let cached: { expires: number; bytes: Promise<Uint8Array> } | undefined;
export function benchRelease(slug = 'intent-hq/intent-bench') {
  if (!validViewRepository(slug)) return Promise.reject(new Error('Invalid repository'));
  if (slug !== 'intent-hq/intent-bench') return download(slug);
  if (!cached || cached.expires < Date.now()) {
    const bytes = download(slug);
    cached = { expires: Date.now() + 300000, bytes };
    bytes.catch(() => {
      if (cached?.bytes === bytes) cached = undefined;
    });
  }
  return cached.bytes;
}
async function download(slug: string) {
  const signal = AbortSignal.timeout(20000);
  const base = 'https://github.com/' + slug + '/releases/';
  let url = base + 'latest/download/intent-view.zip';
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(url, { redirect: 'manual', signal });
    if (response.status === 200 && response.body) {
      const chunks: Uint8Array[] = [];
      let size = 0;
      const reader = response.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 524288) throw new Error('Oversized release');
          chunks.push(value);
        }
        return Buffer.concat(chunks);
      } finally {
        await reader.cancel();
      }
    }
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!location || response.status < 300 || response.status >= 400) break;
    const next = new URL(location, url);
    if (
      !next.href.startsWith(base + 'download/') &&
      next.origin !== 'https://release-assets.githubusercontent.com'
    )
      break;
    url = next.href;
  }
  throw new Error('Missing Bench release');
}
