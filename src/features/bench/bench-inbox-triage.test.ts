// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { changeInboxTriage, readInboxTriage } from './bench-inbox-triage';

import { safeLocalStorage } from '$lib/utils/safe-storage';
vi.mock('$store/renderer/store', async () =>
  (await import('$store/renderer/utils/test-helpers/store-mock')).createAppStoreMockModule({
    dispatch: vi.fn(),
  }),
);
afterEach(() => safeLocalStorage.removeItem('bench-inbox:test'));

it('undoes Done without changing other items or another scope', () => {
  const undo = changeInboxTriage('test', 'a', 0);
  changeInboxTriage('test', 'b', 0);
  undo('other');
  expect(readInboxTriage('test')).toEqual({ a: 0, b: 0 });
  undo('test');
  expect(readInboxTriage('test')).toEqual({ b: 0 });
});

it('restores the original snooze deadline and respects later changes', () => {
  const until = Date.now() + 3600000;
  const undo = changeInboxTriage('test', 'a', until);
  const restore = changeInboxTriage('test', 'a', null);
  undo('test');
  expect(readInboxTriage('test')).toEqual({});
  restore('test');
  expect(readInboxTriage('test')).toEqual({ a: until });
  changeInboxTriage('test', 'a', 0);
  undo('test');
  expect(readInboxTriage('test')).toEqual({ a: 0 });
});

it('can undo a snooze', () => {
  changeInboxTriage('test', 'a', Date.now() + 3600000)('test');
  expect(readInboxTriage('test')).toEqual({});
});
