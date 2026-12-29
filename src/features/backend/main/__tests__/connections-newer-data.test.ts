// @vitest-environment node
/**
 * Going back from a newer app: this version loads, edits, saves and syncs
 * saved computers a newer app wrote, and the newer data is still there.
 * Real store file, store adapter and reconcile; only Electron and the
 * keychain helper are replaced.
 */
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  app: {
    isPackaged: false,
    getPath: (): string => '',
    getAppPath: () => '',
    on() {},
    removeListener() {},
  },
  safeStorage: { isEncryptionAvailable: () => false },
}));
vi.mock('electron', () => ({ ...electron, default: electron }));

import * as store from '../desktop-connections-store';
import { reconcile, type KeychainClient } from '../keychain-sync';
import { storeSyncAdapter } from '../keychain-sync-lifecycle';

let dir: string;
const file = () => path.join(dir, 'backend-connections.json');
const readFile = async () => JSON.parse(await fs.readFile(file(), 'utf8'));
const writeFile = (value: unknown) => fs.writeFile(file(), JSON.stringify(value), 'utf8');
const byId = async (id: string) => (await store.list()).find((record) => record.id === id);

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'newer-connections-'));
  electron.app.getPath = () => dir;
});
afterEach(async () => {
  await store.__drainWriteChainForTesting();
  await fs.rm(dir, { recursive: true, force: true });
});

function row(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: `id-${n}`,
    label: `Computer ${n}`,
    accent: 'teal',
    host: `10.0.0.${n}`,
    port: 8443,
    fingerprint: `AA:0${n}`,
    encToken: { encrypted: false, value: `token-${n}` },
    updatedAt: 1000,
    ...extra,
  };
}

function payload(n: number, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    v: 1,
    label: `Computer ${n}`,
    accent: 'teal',
    host: `10.0.0.${n}`,
    hosts: [`10.0.0.${n}`],
    port: 8443,
    fingerprint: `AA:0${n}`,
    token: `token-${n}`,
    updatedAt: 1000,
    ...extra,
  });
}

function keychainOf(entries: [string, string][]) {
  const items = new Map(entries);
  const client: KeychainClient = {
    async list() {
      return { ok: true, items: [...items].map(([account, p]) => ({ account, payload: p })) };
    },
    async upsert(account, p) {
      items.set(account, p);
      return { ok: true };
    },
    async delete(account) {
      items.delete(account);
      return { ok: true };
    },
  };
  return { items, client, sync: () => reconcile(storeSyncAdapter, { client }) };
}

it('keeps newer saved computers through load, edit, add, forget and save', async () => {
  const unreadable = row(2, { host: { primary: '10.0.0.2' }, route: ['mesh'] });
  const unreadableTombstone = { machine: 'AA:09', deletedAt: 'tomorrow' };
  await writeFile({
    layoutVersion: 7,
    activeId: 'id-2',
    localDeviceIcon: 'hologram',
    localDetectedDeviceKind: 'watch',
    connections: [
      row(1, {
        accent: 'chartreuse',
        deviceIcon: 'hologram',
        detectedDeviceKind: 'watch',
        future: { nested: [1, 'two'] },
      }),
      unreadable,
      row(3),
    ],
    tombstones: [unreadableTombstone],
  });

  expect((await store.list()).map((record) => record.id)).toEqual(['local', 'id-1', 'id-3']);
  expect(await byId('id-1')).toMatchObject({
    accent: 'blue',
    deviceIcon: 'auto',
    detectedDeviceKind: null,
  });

  // The edit dialog sends back the defaults it showed.
  await store.updateMetadata('id-1', {
    label: 'Renamed',
    accent: 'blue',
    deviceIcon: 'auto',
    detectedDeviceKind: null,
  });
  await store.updateMetadata('local', { label: '', accent: null, deviceIcon: 'auto' });
  await store.setDetectedDeviceKind('id-1', null);
  await store.setDetectedDeviceKind('local', null);
  const added = await store.add({
    label: 'Added',
    host: '10.0.0.4',
    port: 8443,
    fingerprint: 'AA:04',
    token: 'token-4',
  });
  await store.forget('id-3');

  const saved = await readFile();
  expect(saved).toMatchObject({
    layoutVersion: 7,
    activeId: 'id-2',
    localDeviceIcon: 'hologram',
    localDetectedDeviceKind: 'watch',
  });
  expect(saved.connections.map((c: { id: string }) => c.id)).toEqual(['id-1', 'id-2', added.id]);
  expect(saved.connections[0]).toMatchObject({
    label: 'Renamed',
    accent: 'chartreuse',
    deviceIcon: 'hologram',
    detectedDeviceKind: 'watch',
    future: { nested: [1, 'two'] },
  });
  expect(saved.connections[1]).toEqual(unreadable);
  expect(saved.tombstones[0]).toEqual(unreadableTombstone);
  expect(saved.tombstones[1]).toMatchObject({ fingerprint: 'AA:03' });

  // Choosing a color on purpose replaces the unknown one.
  await store.updateMetadata('id-1', { label: 'Renamed', accent: 'violet' });
  expect((await readFile()).connections[0].accent).toBe('violet');
});

it('refuses to save over a file whose layout it does not know', async () => {
  const newer = { connections: { 'id-1': row(1) } };
  await writeFile(newer);
  await expect(
    store.add({ label: 'A', host: 'h', port: 1, fingerprint: 'F', token: 't' }),
  ).rejects.toThrow(/unknown shape/);
  expect(await readFile()).toEqual(newer);
});

it('syncs with a newer Mac without deleting or rewriting its data', async () => {
  const frozen = payload(2, { v: 2, label: { text: 'Computer 2' } });
  const { items, sync } = keychainOf([
    ['10.0.0.1:8443', payload(1, { accent: 'chartreuse', future: { on: true } })],
    ['10.0.0.2:8443', frozen],
    ['10.0.0.3:8443', payload(3, { accent: 'chartreuse' })],
  ]);
  const remote = (account: string) => JSON.parse(items.get(account) ?? 'null');
  const idOf = async (label: string) =>
    (await store.list()).find((record) => record.label === label)!.id;

  await sync();
  expect((await store.list()).slice(1).map(({ label, accent }) => [label, accent])).toEqual([
    ['Computer 1', 'blue'],
    ['Computer 3', 'blue'],
  ]);
  expect((await readFile()).connections[0]).toMatchObject({
    accent: 'chartreuse',
    unreadSyncFields: ['future'],
  });

  // An edit here reaches the other Mac with its own data intact, also when the
  // computer moves to another address.
  const first = await idOf('Computer 1');
  await store.updateMetadata(first, { label: 'Renamed', accent: 'blue' });
  await sync();
  expect(remote('10.0.0.1:8443')).toMatchObject({
    label: 'Renamed',
    accent: 'chartreuse',
    future: { on: true },
  });
  await store.updateMetadata(first, { label: 'Renamed', accent: 'blue', host: '10.0.0.9' });
  await sync();
  expect(remote('10.0.0.9:8443')).toMatchObject({ accent: 'chartreuse', future: { on: true } });
  expect(remote('10.0.0.1:8443')).toMatchObject({ deleted: true, token: '' });

  // Forgetting on purpose still deletes everywhere.
  await store.forget(await idOf('Computer 3'));
  await sync();
  expect(remote('10.0.0.3:8443')).toMatchObject({ deleted: true, token: '' });

  expect(items.get('10.0.0.2:8443')).toBe(frozen);
});

it('pulls a synced field again once this version can read it', async () => {
  // As left by an older version that did not know `tcAddress`.
  await writeFile({
    connections: [row(1, { tcAddress: 'tc-old', unreadSyncFields: ['tcAddress'] })],
  });
  const { items, sync } = keychainOf([['10.0.0.1:8443', payload(1, { tcAddress: 'tc-new' })]]);

  await store.updateMetadata('id-1', { label: 'Renamed', accent: 'teal' });
  await sync();
  expect(JSON.parse(items.get('10.0.0.1:8443')!)).toMatchObject({
    label: 'Renamed',
    tcAddress: 'tc-new',
  });
  await sync();
  expect((await readFile()).connections[0].tcAddress).toBe('tc-new');
  expect((await readFile()).connections[0]).not.toHaveProperty('unreadSyncFields');
});
