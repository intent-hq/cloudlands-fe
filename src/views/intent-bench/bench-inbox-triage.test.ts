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

it('keeps Done but ignores old snooze deadlines', () => {
  safeLocalStorage.setItem(
    'bench-inbox:test',
    JSON.stringify({ done: 0, pending: Date.now() + 3600000 }),
  );
  expect(readInboxTriage('test')).toEqual({ done: 0 });
});
