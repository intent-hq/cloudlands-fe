import { benchRepo, limit } from './web-package';
export async function fetchRelease(input: string) {
  if (input.trim().replace(/\/$/, '') !== benchRepo) throw new Error('Unsupported repository');
  const response = await fetch('/__browser-access/bench-release', {
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
  });
  if (
    !response.ok ||
    response.headers.get('content-type') !== 'application/zip' ||
    Number(response.headers.get('content-length')) > limit
  )
    throw new Error('Release unavailable');
  return response.blob();
}
