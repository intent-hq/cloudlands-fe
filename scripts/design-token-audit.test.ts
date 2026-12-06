// @vitest-environment node
// @ui-invariant
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectDesignTokenAudit,
  formatDesignTokenAudit,
  runDesignTokenAudit,
} from './design-token-audit.mjs';

const script = path.resolve(process.cwd(), 'scripts/design-token-audit.mjs');

let repoAuditPromise: ReturnType<typeof collectDesignTokenAudit> | undefined;
function getRepoAudit() {
  repoAuditPromise ??= collectDesignTokenAudit();
  return repoAuditPromise;
}

describe('design token audit', () => {
  it('passes all token ratchets without undefined references', async () => {
    const repoAudit = await getRepoAudit();
    const check = formatDesignTokenAudit('check', repoAudit);
    expect(check.exitCode).toBe(0);
    expect(check.stderr).toBe('');
    expect(formatDesignTokenAudit('undefined', repoAudit).stdout).toBe('');

    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'smoke.svelte'),
        '<style>.ok { --smoke-token: 1px; gap: var(--smoke-token); }</style>',
      );
      const cli = spawnSync(process.execPath, [script, 'check'], {
        encoding: 'utf8',
        env: { ...process.env, DESIGN_TOKEN_AUDIT_SOURCE_ROOT: directory },
      });
      expect(cli.status).toBe(0);
      expect(cli.stderr).toBe('');
      expect(cli.stdout).toContain('token audit passed;');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('produces deterministic, sorted approved-token and alias inventories', async () => {
    const repoAudit = await getRepoAudit();
    const approvedOutput = formatDesignTokenAudit('approved', repoAudit).stdout;
    const aliasesOutput = formatDesignTokenAudit('aliases', repoAudit).stdout;
    const approved = approvedOutput.split('\n');
    const aliases = aliasesOutput.split('\n');
    expect(new Set(approved).size).toBe(approved.length);
    expect(approved).toContain('--background');
    expect(approved).toContain('--danger');
    expect(approved).toContain('--danger-background');
    expect(approved).toContain('--primary-ink');
    expect(approved).toContain('--hover');
    expect(approved).toContain('--focus-ring');
    expect(approved).toContain('--warning-foreground');
    expect(approved).not.toContain('--destructive');
    expect(approved).not.toContain('--destructive-foreground');
    expect(approved).not.toContain('--error-foreground');
    expect(aliases.every((line) => line.split('\t').length === 4)).toBe(true);
    expect((await runDesignTokenAudit('approved')).stdout).toBe(approvedOutput);
    expect(formatDesignTokenAudit('aliases', repoAudit).stdout).toBe(aliasesOutput);

    const sampleAliasToken = aliases[0]?.split('\t')[0];
    if (sampleAliasToken) {
      const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
      try {
        writeFileSync(
          path.join(directory, 'b.svelte'),
          `<div style="color: var(${sampleAliasToken})" />`,
        );
        writeFileSync(
          path.join(directory, 'a.svelte'),
          `<div style="color: var(${sampleAliasToken})" />`,
        );
        const first = (await runDesignTokenAudit('aliases', { sourceRoot: directory })).stdout;
        const second = (await runDesignTokenAudit('aliases', { sourceRoot: directory })).stdout;
        expect(first).toBe(second);
        const aliasLine = first
          .split('\n')
          .find((line) => line.startsWith(`${sampleAliasToken}\t`));
        expect(aliasLine).toMatch(/a\.svelte,.*b\.svelte$/);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });

  it('recognizes the Sonner height without exempting retired or unknown tokens', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'product.svelte'),
        '<div style="height: var(--front-toast-height); width: var(--front-toast-width); font-size: var(--text-body); line-height: var(--text-caption)" />',
      );
      const { stdout: output } = await runDesignTokenAudit('undefined', { sourceRoot: directory });
      expect(output).not.toContain('--front-toast-height');
      expect(output).toContain('--front-toast-width');
      expect(output).toContain('--text-body');
      expect(output).toContain('--text-caption');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps rendered note preview custom properties backed by canonical tokens', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      for (const relativePath of [
        'src/lib/styles/tokens.css',
        'src/features/layout/tab-types/RenderedNotePreview.svelte',
      ]) {
        writeFileSync(
          path.join(directory, path.basename(relativePath)),
          readFileSync(path.resolve(process.cwd(), relativePath), 'utf8'),
        );
      }
      const { stdout: output } = await runDesignTokenAudit('undefined', { sourceRoot: directory });
      expect(output.trim()).toBe('');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('recognizes the Bits UI Select height without exempting other custom properties', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'product.svelte'),
        '<div style="max-height: var(--bits-select-content-available-height); width: var(--bits-select-content-available-width); height: var(--bits-select-content-available-heigth)" />',
      );
      const { stdout: output } = await runDesignTokenAudit('undefined', { sourceRoot: directory });
      expect(output).not.toContain('--bits-select-content-available-height');
      expect(output).toContain('--bits-select-content-available-width');
      expect(output).toContain('--bits-select-content-available-heigth');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('recognizes Bits UI menu sizing without exempting other menu properties', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'product.svelte'),
        '<div style="width: var(--bits-dropdown-menu-anchor-width); min-width: var(--bits-dropdown-menu-anchor-wdith); max-width: var(--bits-dropdown-menu-content-available-width); max-height: var(--bits-menu-content-available-height); transform-origin: var(--bits-dropdown-menu-content-transform-origin)" />',
      );
      const { stdout: output } = await runDesignTokenAudit('undefined', { sourceRoot: directory });
      expect(output).not.toContain('--bits-dropdown-menu-content-available-width');
      expect(output).not.toContain('--bits-menu-content-available-height');
      expect(output).not.toContain('--bits-dropdown-menu-anchor-width');
      expect(output).toContain('--bits-dropdown-menu-anchor-wdith');
      expect(output).toContain('--bits-dropdown-menu-content-transform-origin');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects an allowlisted adapter token outside its owned files', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'product.svelte'),
        '<div style="color: var(--color-bg)" />',
      );
      const { stdout: output } = await runDesignTokenAudit('undefined', { sourceRoot: directory });
      expect(output).toContain('--color-bg');
      expect(output).toContain('product.svelte');
      expect(output).toContain('use an approved semantic role');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('recognizes literal runtime custom-property definitions', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'runtime.ts'),
        [
          "document.documentElement.style.setProperty('--runtime-static', '1px');",
          "const staticUse = 'var(--runtime-static)';",
        ].join('\n'),
      );
      const { stdout: output } = await runDesignTokenAudit('undefined', { sourceRoot: directory });
      expect(output.trim()).toBe('');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects a component-scoped redeclaration of a shared sidebar token', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'provider.svelte'),
        '<div data-slot="sidebar-wrapper"></div>\n<style>\n  [data-slot=sidebar-wrapper] {\n    --sidebar: 0 0% 100%;\n  }\n</style>',
      );
      writeFileSync(
        path.join(directory, 'shell.svelte'),
        '<script lang="ts">\n  let { tone } = $props();\n</script>\n<aside style:--sidebar-foreground={tone} style="--sidebar-border: 0 0% 90%"></aside>',
      );
      writeFileSync(
        path.join(directory, 'runtime.ts'),
        "document.body.style.setProperty('--sidebar-accent', '0 0% 50%');",
      );
      writeFileSync(
        path.join(directory, 'shell.ct.spec.ts'),
        "root.style.setProperty('--sidebar', '0 0% 100%');",
      );
      const result = await runDesignTokenAudit('check', { sourceRoot: directory });
      expect(result.exitCode).toBe(1);
      const lines = result.stderr.trim().split('\n');
      expect(lines).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/provider\.svelte: redeclares --sidebar;/),
          expect.stringMatching(/shell\.svelte: redeclares --sidebar-foreground;/),
          expect.stringMatching(/shell\.svelte: redeclares --sidebar-border;/),
          expect.stringMatching(/runtime\.ts: redeclares --sidebar-accent;/),
        ]),
      );
      expect(lines.filter((line) => line.includes('redeclares'))).toHaveLength(4);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('recognizes Svelte style directive custom-property definitions without exempting other properties', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'Scene.svelte'),
        [
          '<script lang="ts">',
          '  let { scale } = $props();',
          '  const hint = \'style:--fixture-script-string="1"\';',
          '</script>',
          '',
          '<!-- Example: style:--fixture-comment="1" -->',
          '<div',
          '  class="scene"',
          '  style:--fixture-scale={scale}',
          '  style:--fixture-quoted="1.5"',
          '  title="style:--fixture-attribute-value=1"',
          '>',
          '  Example style:--fixture-text="1" {hint}',
          '  <span style:--fixture-inline={scale} style:color="red">label</span>',
          '</div>',
        ].join('\n'),
      );
      writeFileSync(
        path.join(directory, 'strings.ts'),
        "export const example = 'style:--fixture-ts-string={value}';",
      );
      writeFileSync(
        path.join(directory, 'Node.svelte'),
        [
          '<style>',
          '  .label {',
          '    transform: scale(var(--fixture-scale));',
          '    opacity: var(--fixture-quoted);',
          '    line-height: var(--fixture-inline);',
          '    gap: var(--fixture-other);',
          '    margin: var(--fixture-comment);',
          '    padding: var(--fixture-text);',
          '    top: var(--fixture-attribute-value);',
          '    left: var(--fixture-script-string);',
          '    right: var(--fixture-ts-string);',
          '  }',
          '</style>',
        ].join('\n'),
      );
      const { stdout: output } = await runDesignTokenAudit('undefined', { sourceRoot: directory });
      expect(output).not.toContain('--fixture-scale');
      expect(output).not.toContain('--fixture-quoted');
      expect(output).not.toContain('--fixture-inline');
      expect(output).toContain('--fixture-other');
      expect(output).toContain('--fixture-comment');
      expect(output).toContain('--fixture-text');
      expect(output).toContain('--fixture-attribute-value');
      expect(output).toContain('--fixture-script-string');
      expect(output).toContain('--fixture-ts-string');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('ignores negative assertions without accepting dynamic definitions or positive assertions', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'scanner.test.ts'),
        [
          "document.documentElement.style.setProperty(runtimeName, '1px');",
          "document.documentElement.style.setProperty(`--${runtimeName}`, '1px');",
          "document.documentElement.style.setProperty(`--runtime-offset-${runtimeName}`, '1px');",
          "const actualUse = 'var(--runtime-dynamic)';",
          "const templateUse = 'var(--runtime-template-dynamic)';",
          "const fixedPrefixUse = 'var(--runtime-offset-unrelated)';",
          "expect(source).not.toContain('var(--removed-token)');",
          "expect(source).toContain('var(--asserted-token)');",
        ].join('\n'),
      );
      const { stdout: output } = await runDesignTokenAudit('undefined', { sourceRoot: directory });
      expect(output).toContain('--runtime-dynamic');
      expect(output).toContain('--runtime-template-dynamic');
      expect(output).toContain('--runtime-offset-unrelated');
      expect(output).toContain('--asserted-token');
      expect(output).not.toContain('--removed-token');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('does not let an unterminated utility assertion consume later lines', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(
        path.join(directory, 'scanner.test.ts'),
        [
          "expect(source).not.toContain('max-w-[var(--content-measure-');",
          "const className = 'w-[42px]';",
        ].join('\n'),
      );
      const { stdout: output } = await runDesignTokenAudit('raw', { sourceRoot: directory });
      expect(output).toContain('arbitrary\t1');
      expect(output).toContain('scanner.test.ts\t0\t1');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('requires every undefined-token exception to name its owned files', () => {
    const allowlist = JSON.parse(
      readFileSync(path.resolve(process.cwd(), 'scripts/design-token-allowlist.json'), 'utf8'),
    );
    expect(
      allowlist.undefined.every((entry: { allowedFiles?: string[] }) => entry.allowedFiles?.length),
    ).toBe(true);
    expect(
      allowlist.controlHeightExceptions.every(
        (entry: {
          files?: string[];
          owner?: string;
          reason?: string;
          replacement?: string;
          removalCondition?: string;
        }) =>
          entry.files?.length &&
          entry.owner &&
          entry.reason &&
          entry.replacement &&
          entry.removalCondition,
      ),
    ).toBe(true);
    expect(allowlist.canonicalRaw['src/lib/components/ui/kbd/ShortcutChip.svelte']).toEqual({
      palette: 0,
      arbitrary: 1,
    });
    expect(allowlist.canonicalRaw['src/lib/components/ui/toast/Toast.svelte']).toEqual({
      palette: 0,
      arbitrary: 25,
    });
  });

  it('reports the file, raw utility, and replacement family when a ratchet grows', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'design-token-audit-'));
    try {
      writeFileSync(path.join(directory, 'product.svelte'), 'bg-red-500 '.repeat(903));
      const result = await runDesignTokenAudit('check', { sourceRoot: directory });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain('product.svelte');
      expect(result.stderr).toContain('bg-red-500');
      expect(result.stderr).toContain('approved semantic color family');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
