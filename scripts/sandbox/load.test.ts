// @vitest-environment node
import { describe, expect, it } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain .mjs module without type declarations
import { loadVerdict, parseLoadArgs } from './load.mjs';

describe('parseLoadArgs', () => {
  it('uses tunnel-like defaults', () => {
    expect(parseLoadArgs(['--url', 'http://127.0.0.1:6496/'])).toEqual({
      url: 'http://127.0.0.1:6496/',
      latencyMs: 200,
      mbps: 20,
      budgetSeconds: 180,
      out: '.demo-artifacts/sandbox/load.json',
    });
  });

  it('reads overrides and drops the pnpm separator', () => {
    expect(
      parseLoadArgs([
        '--',
        '--url',
        'http://127.0.0.1:1/',
        '--latency',
        '50',
        '--mbps',
        '2.5',
        '--budget',
        '90',
        '--out',
        'x.json',
      ]),
    ).toEqual({
      url: 'http://127.0.0.1:1/',
      latencyMs: 50,
      mbps: 2.5,
      budgetSeconds: 90,
      out: 'x.json',
    });
  });

  it('requires a URL', () => {
    expect(() => parseLoadArgs([])).toThrow(/--url/);
  });

  it.each([[['--latency', '-1']], [['--mbps', '0']], [['--budget', 'soon']]])(
    'rejects invalid numbers %j',
    (extra) => {
      expect(() => parseLoadArgs(['--url', 'http://127.0.0.1:1/', ...extra])).toThrow(
        /must be a positive number|must be a non-negative number/,
      );
    },
  );

  it('rejects unknown arguments', () => {
    expect(() => parseLoadArgs(['--url', 'http://127.0.0.1:1/', '--fast'])).toThrow(/--fast/);
  });
});

describe('loadVerdict', () => {
  const options = { latencyMs: 200, mbps: 20, budgetSeconds: 180 };
  const base = { requests: 3200, wireBytes: 31_000_000, failures: [] };

  it('passes when the app mounts within the budget', () => {
    const verdict = loadVerdict({ ...base, mounted: true, seconds: 120.4 }, options);
    expect(verdict.ok).toBe(true);
    expect(verdict.message).toMatch(/mounted in 120\.4 s/);
    expect(verdict.message).toMatch(/3200 requests, 31\.0 MB/);
  });

  it('fails when the app mounts after the budget', () => {
    const verdict = loadVerdict({ ...base, mounted: true, seconds: 640 }, options);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toMatch(/over the 180 s budget/);
  });

  it('fails with what loaded so far when the app never mounts', () => {
    const verdict = loadVerdict({ ...base, mounted: false, seconds: 180 }, options);
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toMatch(/still on the splash after 180 s/);
    expect(verdict.message).toMatch(/200 ms, 20 Mbit\/s/);
  });

  it('names a load failure even when the splash later cleared', () => {
    const verdict = loadVerdict(
      {
        ...base,
        mounted: true,
        seconds: 30,
        failures: ['504 Outdated Optimize Dep http://127.0.0.1:1/node_modules/.vite/deps/x.js'],
      },
      options,
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.message).toMatch(/504 Outdated Optimize Dep/);
  });
});
