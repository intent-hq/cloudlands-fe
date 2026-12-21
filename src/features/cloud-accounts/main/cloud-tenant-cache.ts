/**
 * The last cloud tenant list, on disk, so machine rails restored at start know
 * their cloud tenants before the account API answers. It holds what
 * `GET /v1/tenants` returned (ids, names, hosts, roles): no token. Writes go
 * to a temp file and are renamed, so a crash leaves the old or the new list.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { CloudTenant } from '$shared/types/cloud-account';
import { parseTenant } from './account-api';
import type { CloudTenantCache } from './cloud-tenants';

export function createCloudTenantCache(filePath: string): CloudTenantCache {
  let chain: Promise<unknown> = Promise.resolve();
  return {
    async load() {
      let text: string;
      try {
        text = await fs.readFile(filePath, 'utf8');
      } catch {
        return [];
      }
      try {
        const parsed = JSON.parse(text) as { version?: unknown; tenants?: unknown };
        if (parsed.version !== 1 || !Array.isArray(parsed.tenants)) return [];
        return parsed.tenants.flatMap((entry) => {
          const tenant = parseTenant(entry);
          return tenant ? [tenant] : [];
        });
      } catch {
        return [];
      }
    },
    save(tenants: CloudTenant[]) {
      const write = async () => {
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        const body = JSON.stringify({
          version: 1,
          tenants: tenants.map((t) => ({
            id: t.id,
            org_id: t.orgId,
            name: t.name,
            status: t.status,
            host: t.host,
            role: t.role,
          })),
        });
        const temp = `${filePath}.${process.pid}.tmp`;
        await fs.writeFile(temp, body, { mode: 0o600 });
        await fs.rename(temp, filePath);
      };
      const run = chain.then(write, write);
      chain = run.catch(() => {});
      return run;
    },
  };
}
