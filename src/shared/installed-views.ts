import { z } from 'zod';

const id = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,63}$/)
  .refine(
    (value) =>
      !['bench', 'default', 'restore', 'both', 'constructor', 'con', 'prn', 'aux', 'nul'].includes(
        value,
      ) && !/^(com|lpt)[0-9]$/.test(value),
  );
const viewRepositorySchema = z
  .string()
  .max(256)
  .regex(/^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*\/?$/i);
export const installedSource = z.union([viewRepositorySchema, z.string().startsWith('file:///')]);
export const permission = z.enum(['workspaces.read', 'workspaces.open', 'workspaces.remote']);
export type ViewPermission = z.infer<typeof permission>;

export const viewManifestSchema = z
  .object({
    id,
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]*$/u)
      .refine((value) => value.trim() === value && value.toLowerCase() !== 'default'),
    version: z.string().regex(/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/),
    sdkVersion: z.literal(1),
    desktopShell: z.enum(['bench', 'custom']).optional(),
    shellApi: z.literal(1).optional(),
    permissions: z
      .array(permission)
      .max(3)
      .refine((values) => new Set(values).size === values.length),
  })
  .strict();
export type ViewManifest = z.infer<typeof viewManifestSchema>;
export function isBenchPackage(
  view: Pick<ViewManifest, 'id' | 'desktopShell'> & { repository: string },
) {
  return (
    view.desktopShell === 'bench' &&
    view.id === 'intent-bench' &&
    (view.repository === 'https://github.com/intent-hq/intent-bench' ||
      view.repository.startsWith('file:///'))
  );
}
export function isShellPackage(view: ViewManifest & { repository: string }) {
  return (
    isBenchPackage(view) ||
    (view.desktopShell === 'custom' &&
      view.shellApi === 1 &&
      view.id !== 'intent-bench' &&
      view.name.toLowerCase() !== 'bench' &&
      !view.permissions.length)
  );
}
export type TrustedShell = { js: string; css: string; digest: string };
export type ViewBundle = { manifest: ViewManifest; js: string; css: string; repository: string };
export type InstalledView = ViewManifest & {
  repository: string;
  grants?: ViewPermission[];
  developmentRevision?: string;
  shellDigest?: string;
  autoUpdate: boolean;
  canRollback: boolean;
};

export const viewRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('development') }).strict(),
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('preview'), repository: viewRepositorySchema }).strict(),
  z
    .object({
      action: z.literal('install'),
      repository: viewRepositorySchema,
      manifest: viewManifestSchema,
      grants: viewManifestSchema.shape.permissions.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('grant'),
      id,
      repository: installedSource,
      version: viewManifestSchema.shape.version,
      permission,
      enabled: z.boolean(),
    })
    .strict(),
  z.object({ action: z.literal('load'), id }).strict(),
  z.object({ action: z.literal('remove'), id }).strict(),
  z.object({ action: z.literal('rollback'), id }).strict(),
  z.object({ action: z.literal('update'), id }).strict(),
  z.object({ action: z.literal('autoUpdate'), id, enabled: z.boolean() }).strict(),
]);
export type ViewRequest = z.infer<typeof viewRequestSchema>;
export type ViewResponse = { views: InstalledView[]; preview?: ViewManifest; bundle?: ViewBundle };
