import { benchRepo, limit } from './web-package';
export async function fetchRelease(input: string) {
  const repo = input.trim().replace(/\/$/, '');
  if (!/^https:\/\/github\.com\/[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/.test(repo))
    throw new Error('Unsupported repository');
  const response = await fetch(
    '/__browser-access/bench-release' +
      (repo === benchRepo
        ? ''
        : '?repo=' + encodeURIComponent(repo.slice('https://github.com/'.length))),
    {
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
    },
  );
  if (
    !response.ok ||
    response.headers.get('content-type') !== 'application/zip' ||
    Number(response.headers.get('content-length')) > limit
  )
    throw new Error('Release unavailable');
  return response.blob();
}
