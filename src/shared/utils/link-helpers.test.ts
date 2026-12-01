import { describe, expect, it } from 'vitest';
import { isExplicitLoopbackAliasUrl } from './link-helpers';

describe('isExplicitLoopbackAliasUrl', () => {
  it.each([
    'http://daemon.localhost:3000/app',
    'https://DAEMON.localhost/',
    'http://client.localhost:8080',
  ])('recognizes the explicit alias %s', (url) => {
    expect(isExplicitLoopbackAliasUrl(url)).toBe(true);
  });

  it.each([
    'http://127.0.0.1:3000/',
    'http://localhost:3000/',
    'http://[::1]:3000/',
    'https://example.org/',
    'http://other.daemon.localhost/',
    'not a url',
  ])('leaves %s alone', (url) => {
    expect(isExplicitLoopbackAliasUrl(url)).toBe(false);
  });
});
