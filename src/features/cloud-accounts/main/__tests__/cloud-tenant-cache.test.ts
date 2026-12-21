import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createCloudTenantCache } from '../cloud-tenant-cache';
import { tenant } from './fakes';

const dirs: string[] = [];
async function tempFile() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cloud-tenant-cache-'));
  dirs.push(dir);
  return path.join(dir, 'cloud-tenants.json');
}
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('cloud tenant cache', () => {
  it('round-trips the list and reads a missing or broken file as empty', async () => {
    const file = await tempFile();
    const cache = createCloudTenantCache(file);
    expect(await cache.load()).toEqual([]);
    const list = [tenant('tabc', { role: 'admin' }), tenant('tdef')];
    await cache.save(list);
    expect(await createCloudTenantCache(file).load()).toEqual(list);
    await fs.writeFile(file, '{not json');
    expect(await cache.load()).toEqual([]);
  });

  it('never writes a token', async () => {
    const file = await tempFile();
    await createCloudTenantCache(file).save([
      { ...tenant('tabc'), token: 'secret' } as unknown as ReturnType<typeof tenant>,
    ]);
    expect(await fs.readFile(file, 'utf8')).not.toContain('secret');
  });
});
