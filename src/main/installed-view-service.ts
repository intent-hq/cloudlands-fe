import { z } from 'zod';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { open, realpath, lstat, mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { unzipSync } from 'fflate';
import {
  permission,
  isBenchPackage,
  viewManifestSchema,
  installedSource,
  viewRequestSchema,
  type ViewManifest,
  type TrustedShell,
  type ViewBundle,
  type ViewRequest,
  type ViewResponse,
} from '../shared/installed-views';

const shellSchema = z.object({ js: z.string(), css: z.string(), digest: z.string() });
const digestShell = (js: string, css: string) =>
  createHash('sha256')
    .update(JSON.stringify([1, js, css]))
    .digest('hex');
const storedBundle = z.object({
  manifest: viewManifestSchema,
  repository: installedSource,
  js: z.string(),
  css: z.string(),
  shell: shellSchema.optional(),
  developmentRevision: z.string().optional(),
  approvedDigest: z.string().optional(),
});
const storedEntries = z.array(
  z.object({
    current: storedBundle,
    previous: storedBundle.optional(),
    grants: z.array(permission).optional(),
    autoUpdate: z.boolean(),
  }),
);
type Entry = z.infer<typeof storedEntries>[number];
// Migrate earlier installs with only the capabilities accepted at installation.
function granted(entry: Entry) {
  return entry.current.manifest.permissions.filter((p) =>
    entry.grants ? entry.grants.includes(p) : p !== 'workspaces.remote',
  );
}
const LIMIT = 4 * 1024 * 1024;
const canonical = (repository: string) => repository.replace(/\/$/, '').toLowerCase();
const newer = (a: string, b: string) => {
  const left = a.split('.').map(Number),
    right = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i];
  return false;
};

async function download(url: string, limit: number): Promise<Uint8Array> {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(30_000),
    redirect: 'error',
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (!response.ok || !response.body) throw new Error('View download failed');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error('View download exceeds size limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function bundle(repository: string): Promise<z.infer<typeof storedBundle>> {
  repository = canonical(repository);
  const repo = repository.slice('https://github.com/'.length);
  const release = JSON.parse(
    new TextDecoder().decode(
      await download(`https://api.github.com/repos/${repo}/releases/latest`, 1024 * 1024),
    ),
  );
  if (release.draft || release.prerelease || !Array.isArray(release.assets))
    throw new Error('No stable view release');
  const assets = release.assets.filter(
    (asset: { name?: string }) => asset.name === 'intent-view.zip',
  );
  if (assets.length !== 1) throw new Error('Release must contain intent-view.zip');
  const url = new URL(assets[0].browser_download_url);
  if (
    url.origin !== 'https://github.com' ||
    !url.pathname.toLowerCase().startsWith(`/${repo}/releases/download/`)
  )
    throw new Error('Invalid release asset URL');
  // GitHub release assets redirect to its dedicated immutable asset host.
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  const location = response.headers.get('location');
  await response.body?.cancel();
  if (!location) throw new Error('Missing release asset redirect');
  const target = new URL(location);
  if (
    target.protocol !== 'https:' ||
    target.hostname !== 'release-assets.githubusercontent.com' ||
    target.username ||
    target.password ||
    target.port
  )
    throw new Error('Invalid asset redirect');
  const zip = await download(target.href, LIMIT);
  return decodeBundle(repository, zip);
}
function decodeBundle(repository: string, zip: Uint8Array): Entry['current'] {
  const names = new Set<string>();
  let total = 0;
  const files = unzipSync(zip, {
    filter: (file) => {
      if (
        !['intent-view.json', 'view.js', 'view.css', 'shell.js', 'shell.css'].includes(file.name) ||
        names.has(file.name)
      )
        throw new Error('Unexpected or duplicate ZIP entry');
      names.add(file.name);
      total += file.originalSize;
      if (total > LIMIT || file.originalSize > LIMIT)
        throw new Error('Expanded view exceeds size limit');
      return true;
    },
  });
  if (!names.has('intent-view.json')) throw new Error('Incomplete view bundle');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const manifest = viewManifestSchema.parse(JSON.parse(decoder.decode(files['intent-view.json'])));
  if (manifest.desktopShell && !isBenchPackage({ ...manifest, repository }))
    throw new Error('Only the official Intent Bench repository may request the Bench layout');
  const hasShell = manifest.shellApi === 1;
  if (hasShell && !isBenchPackage({ ...manifest, repository }))
    throw new Error('Only official Bench may include shell code');
  if (
    names.size !== 3 ||
    (hasShell
      ? !names.has('shell.js') || !names.has('shell.css') || manifest.permissions.length > 0
      : !names.has('view.js') || !names.has('view.css'))
  )
    throw new Error('Shell files do not match manifest');
  const js = hasShell ? decoder.decode(files['shell.js']) : '';
  const css = hasShell ? decoder.decode(files['shell.css']) : '';
  return {
    ...(hasShell ? { shell: { js, css, digest: digestShell(js, css) } } : {}),
    manifest,
    js: hasShell ? '' : decoder.decode(files['view.js']),
    css: hasShell ? '' : decoder.decode(files['view.css']),
    repository,
  };
}

async function developmentBuild(repository: string, revision?: string) {
  const directory = fileURLToPath(repository);
  if ((await realpath(directory)) !== directory) throw new Error('Development directory changed');
  const path = join(directory, 'intent-view.zip');
  const info = await lstat(path);
  if (!info.isFile() || info.size > LIMIT) throw new Error('Invalid local view archive');
  const stamp = [info.ino, info.size, info.mtimeMs, info.ctimeMs].join('-');
  if (revision === stamp) return;
  const handle = await open(path, 'r');
  try {
    const data = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(data);
    if (bytesRead !== info.size) throw new Error('Incomplete build');
    return { ...decodeBundle(repository, data), developmentRevision: stamp };
  } finally {
    await handle.close();
  }
}

/** Stores executable assets as inert data; privileged code requires separate native approval. */
export class InstalledViewService {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly root: string,
    private readonly approve?: (details: {
      repository: string;
      manifest: ViewManifest;
      digest: string;
    }) => Promise<boolean>,
  ) {}
  private trusted(bundle: Entry['current']): TrustedShell | undefined {
    const shell = bundle.shell;
    if (
      !shell ||
      bundle.manifest.shellApi !== 1 ||
      !isBenchPackage({ ...bundle.manifest, repository: bundle.repository }) ||
      bundle.approvedDigest !== shell.digest ||
      digestShell(shell.js, shell.css) !== shell.digest
    )
      return undefined;
    return shell;
  }
  async trustedShell(digest: string): Promise<TrustedShell> {
    for (const entry of await this.read()) {
      const shell = this.trusted(entry.current);
      if (shell?.digest === digest) return shell;
    }
    throw new Error('Shell is not trusted');
  }
  private async authorize(next: Entry['current'], current?: Entry['current'], manual = true) {
    if (!next.shell) return;
    if (current && this.trusted(current)?.digest === next.shell.digest) {
      next.approvedDigest = next.shell.digest;
      return;
    }
    if (
      !manual ||
      !this.approve ||
      !(await this.approve({
        repository: next.repository,
        manifest: next.manifest,
        digest: next.shell.digest,
      }))
    )
      throw new Error('Shell approval required');
    next.approvedDigest = next.shell.digest;
  }
  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => undefined);
    return next;
  }
  private async read(): Promise<Entry[]> {
    try {
      return storedEntries.parse(JSON.parse(await readFile(join(this.root, 'views.json'), 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  private async save(entries: Entry[]): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const temp = join(this.root, `${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(entries), { mode: 0o600, flag: 'wx' });
      await rename(temp, join(this.root, 'views.json'));
    } finally {
      await rm(temp, { force: true });
    }
  }
  private async update(entry: Entry, manual = true): Promise<boolean> {
    const next = await bundle(entry.current.repository);
    if (next.manifest.id !== entry.current.manifest.id)
      throw new Error('Repository changed view identity');
    if (!newer(next.manifest.version, entry.current.manifest.version)) return false;
    if (next.manifest.desktopShell !== entry.current.manifest.desktopShell)
      throw new Error('Layout changed. Review a fresh install.');
    if (next.manifest.permissions.some((p) => !entry.current.manifest.permissions.includes(p)))
      throw new Error('Update requires new permissions');
    await this.authorize(next, entry.current, manual);
    entry.grants = granted(entry).filter((p) => next.manifest.permissions.includes(p));
    entry.previous = entry.current;
    entry.current = next;
    return true;
  }
  installDevelopment(directory: string, approve: (build: ViewBundle) => Promise<boolean>) {
    return this.serial(async () => {
      const repository = pathToFileURL(await realpath(directory)).href;
      const current = await developmentBuild(repository);
      if (!current) throw new Error('Missing build');
      const entries = await this.read();
      const existing = entries.find((e) => e.current.manifest.id === current.manifest.id);
      if (existing && existing.current.repository !== repository)
        throw new Error('Remove the existing view before switching sources');
      if (!(await approve(current))) return;
      if (current.shell) current.approvedDigest = current.shell.digest;
      const entry = {
        current,
        autoUpdate: false,
        grants: existing
          ? granted(existing).filter((p) => current.manifest.permissions.includes(p))
          : [],
      };
      if (existing) entries.splice(entries.indexOf(existing), 1, entry);
      else entries.push(entry);
      await this.save(entries);
    });
  }
  refreshDevelopment(sources: { repository: string; developmentRevision?: string }[]) {
    return this.serial(async () => {
      let changed = false;
      for (const source of sources) {
        if (!source.developmentRevision) continue;
        const next = await developmentBuild(source.repository, source.developmentRevision).catch(
          () => undefined,
        );
        if (!next) continue;
        const entries = await this.read();
        const entry = entries.find(
          (e) =>
            e.current.repository === source.repository &&
            e.current.developmentRevision === source.developmentRevision,
        );
        if (!entry) continue;
        const old = entry.current.manifest;
        if (
          next.manifest.id !== old.id ||
          next.manifest.shellApi !== old.shellApi ||
          next.manifest.desktopShell !== old.desktopShell ||
          next.manifest.permissions.some((p) => !old.permissions.includes(p))
        )
          continue;
        if (next.shell) {
          if (!this.trusted(entry.current)) continue;
          next.approvedDigest = next.shell.digest;
        }
        entry.grants = granted(entry).filter((p) => next.manifest.permissions.includes(p));
        entry.current = next;
        await this.save(entries);
        changed = true;
      }
      return changed;
    });
  }
  async request(input: ViewRequest): Promise<ViewResponse> {
    const request = viewRequestSchema.parse(input);
    if (request.action === 'development') throw new Error('Native directory picker required');
    const execute = async () => {
      const entries = await this.read();
      let preview: ViewResponse['preview'], loaded: ViewBundle | undefined;
      if (request.action === 'preview') preview = (await bundle(request.repository)).manifest;
      else if (request.action === 'install') {
        const next = await bundle(request.repository);
        if (JSON.stringify(next.manifest) !== JSON.stringify(request.manifest))
          throw new Error('Release changed; preview again');
        await this.authorize(
          next,
          entries.find((e) => e.current.repository === next.repository)?.current,
        );
        const approved =
          request.grants ?? next.manifest.permissions.filter((p) => p !== 'workspaces.remote');
        if (approved.some((p) => !next.manifest.permissions.includes(p)))
          throw new Error('Permission not requested');
        if (
          entries.some(
            (e) =>
              e.current.manifest.id === next.manifest.id ||
              e.current.repository === next.repository,
          )
        ) {
          const existing = entries.find(
            (e) =>
              e.current.manifest.id === next.manifest.id &&
              e.current.repository === next.repository,
          );
          if (
            !existing ||
            !newer(next.manifest.version, existing.current.manifest.version) ||
            next.manifest.desktopShell !== existing.current.manifest.desktopShell
          )
            throw new Error('View already installed');
          const before = granted(existing);
          existing.grants = approved.filter(
            (p) => before.includes(p) || !existing.current.manifest.permissions.includes(p),
          );
          existing.previous = existing.current;
          existing.current = next;
        } else entries.push({ current: next, grants: approved, autoUpdate: true });
        await this.save(entries);
      } else if (request.action !== 'list') {
        const index = entries.findIndex((e) => e.current.manifest.id === request.id);
        if (index < 0) throw new Error('View not installed');
        const entry = entries[index];
        if (
          entry.current.developmentRevision &&
          ['update', 'autoUpdate', 'rollback'].includes(request.action)
        )
          throw new Error('Development views follow local builds');
        switch (request.action) {
          case 'load':
            if (entry.current.manifest.shellApi) throw new Error('Use trusted shell channel');
            loaded = {
              repository: entry.current.repository,
              js: entry.current.js,
              css: entry.current.css,
              manifest: { ...entry.current.manifest, permissions: granted(entry) },
            };
            break;
          case 'grant':
            {
              const { repository, manifest } = entry.current;
              if (
                request.repository !== repository ||
                request.version !== manifest.version ||
                !manifest.permissions.includes(request.permission)
              )
                throw new Error('Review the current view permissions');
              const grants = new Set(granted(entry));
              if (request.enabled) grants.add(request.permission);
              else grants.delete(request.permission);
              entry.grants = [...grants];
            }
            break;
          case 'remove':
            entries.splice(index, 1);
            break;
          case 'autoUpdate':
            entry.autoUpdate = request.enabled;
            break;
          case 'update':
            await this.update(entry);
            break;
          case 'rollback':
            if (!entry.previous) throw new Error('No rollback available');
            if (entry.previous.shell && !this.trusted(entry.previous))
              throw new Error('Rollback shell is not trusted');
            entry.grants = granted(entry).filter((p) =>
              entry.previous?.manifest.permissions.includes(p),
            );
            entry.current = entry.previous;
            delete entry.previous;
            entry.autoUpdate = false;
            break;
        }
        if (request.action !== 'load') await this.save(entries);
      }
      return {
        views: entries.map((e) => ({
          ...e.current.manifest,
          repository: e.current.repository,
          developmentRevision: e.current.developmentRevision,
          grants: granted(e),
          shellDigest: this.trusted(e.current)?.digest,
          autoUpdate: e.autoUpdate,
          canRollback: !!e.previous,
        })),
        ...(preview ? { preview } : {}),
        ...(loaded ? { bundle: loaded } : {}),
      };
    };
    // Atomic file replacement lets Home read a complete cached bundle even while offline.
    return request.action === 'load' || request.action === 'list'
      ? execute()
      : this.serial(execute);
  }
  checkUpdates(): Promise<boolean> {
    return this.serial(async () => {
      const entries = await this.read();
      let changed = false;
      for (const entry of entries) {
        if (!entry.autoUpdate) continue;
        try {
          changed = (await this.update(entry, false)) || changed;
        } catch {
          /* Keep the last working bundle on failed or unsafe updates. */
        }
      }
      if (changed) await this.save(entries);
      return changed;
    });
  }
}
