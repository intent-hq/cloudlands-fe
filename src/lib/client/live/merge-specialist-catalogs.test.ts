import { describe, expect, it } from 'vitest';
import type { SpecialistCatalog, SpecialistDef } from '../app-client';
import {
  hasGlobalMissingSkills,
  mergeSpecialistCatalogs,
  needsFullWorkspaceCatalogFallback,
} from './merge-specialist-catalogs';

const makeDef = (overrides: Partial<SpecialistDef> & { id: string }): SpecialistDef => ({
  name: overrides.id,
  description: '',
  source: 'bundled',
  ...overrides,
});

describe('mergeSpecialistCatalogs', () => {
  it('reuses global specialists and diagnostics when project catalog is empty', () => {
    const globalCatalog: SpecialistCatalog = {
      specialists: [makeDef({ id: 'developer' })],
      importDiagnostics: [
        {
          path: '/home/u/.claude/agents/bad.md',
          source: 'user',
          code: 'invalid',
          message: 'bad',
        },
      ],
    };

    const merged = mergeSpecialistCatalogs(globalCatalog, { specialists: [] });

    expect(merged).toEqual(globalCatalog);
    expect(merged.specialists).not.toBe(globalCatalog.specialists);
  });

  it('merges native overrides with project > user > bundled precedence in sorted id order', () => {
    const globalCatalog: SpecialistCatalog = {
      specialists: [
        makeDef({ id: 'developer', name: 'User Dev', source: 'user', path: '/u/developer.md' }),
        makeDef({ id: 'verifier', name: 'Bundled Verifier', source: 'bundled' }),
      ],
    };
    const projectCatalog: SpecialistCatalog = {
      specialists: [
        makeDef({ id: 'alpha', name: 'Project Alpha', source: 'project', path: '/p/alpha.md' }),
        makeDef({
          id: 'developer',
          name: 'Project Dev',
          source: 'project',
          path: '/p/developer.md',
        }),
      ],
    };

    const merged = mergeSpecialistCatalogs(globalCatalog, projectCatalog);

    expect(merged.specialists.map((s) => [s.id, s.source, s.name])).toEqual([
      ['alpha', 'project', 'Project Alpha'],
      ['developer', 'project', 'Project Dev'],
      ['verifier', 'bundled', 'Bundled Verifier'],
    ]);
    expect(merged.importDiagnostics).toBeUndefined();
  });

  it('shadows user Claude imports matched by project native ids, aliases, or project imports and combines diagnostics', () => {
    const globalCatalog: SpecialistCatalog = {
      specialists: [
        makeDef({ id: 'spec-writer', aliases: ['coordinator'], source: 'bundled' }),
        makeDef({
          id: 'review-bot',
          source: 'user',
          importedFrom: 'claude-code',
          path: '/home/u/.claude/agents/review-bot.md',
        }),
        makeDef({
          id: 'aliased-bot',
          source: 'user',
          importedFrom: 'claude-code',
          path: '/home/u/.claude/agents/aliased-bot.md',
        }),
        makeDef({
          id: 'shared-import',
          source: 'user',
          importedFrom: 'claude-code',
          path: '/home/u/.claude/agents/shared-import.md',
        }),
        makeDef({
          id: 'user-only-import',
          source: 'user',
          importedFrom: 'claude-code',
          path: '/home/u/.claude/agents/user-only-import.md',
        }),
      ],
      importDiagnostics: [
        {
          path: '/home/u/.claude/agents/bad-user.md',
          source: 'user',
          code: 'invalid',
          message: 'user invalid',
        },
      ],
    };

    const projectCatalog: SpecialistCatalog = {
      specialists: [
        makeDef({
          id: 'review-bot',
          name: 'Project Native Review Bot',
          source: 'project',
          path: '/proj/.intent/specialists/review-bot.md',
          aliases: ['aliased-bot'],
        }),
        makeDef({
          id: 'shared-import',
          name: 'Project Shared Import',
          source: 'project',
          importedFrom: 'claude-code',
          path: '/proj/.claude/agents/shared-import.md',
        }),
      ],
      importDiagnostics: [
        {
          path: '/proj/.claude/agents/coordinator.md',
          source: 'project',
          code: 'shadowed',
          message: 'Another definition with this name takes precedence.',
          specialistId: 'coordinator',
        },
      ],
    };

    const merged = mergeSpecialistCatalogs(globalCatalog, projectCatalog);

    expect(merged.specialists.map((s) => [s.id, s.source, s.importedFrom ?? 'native'])).toEqual([
      ['review-bot', 'project', 'native'],
      ['shared-import', 'project', 'claude-code'],
      ['spec-writer', 'bundled', 'native'],
      ['user-only-import', 'user', 'claude-code'],
    ]);
    expect(merged.importDiagnostics).toEqual([
      {
        path: '/home/u/.claude/agents/bad-user.md',
        source: 'user',
        code: 'invalid',
        message: 'user invalid',
      },
      {
        path: '/proj/.claude/agents/coordinator.md',
        source: 'project',
        code: 'shadowed',
        message: 'Another definition with this name takes precedence.',
        specialistId: 'coordinator',
      },
      {
        path: '/home/u/.claude/agents/review-bot.md',
        source: 'user',
        code: 'shadowed',
        message: 'Another definition with this name takes precedence.',
        specialistId: 'review-bot',
        winnerPath: '/proj/.intent/specialists/review-bot.md',
      },
      {
        path: '/home/u/.claude/agents/aliased-bot.md',
        source: 'user',
        code: 'shadowed',
        message: 'Another definition with this name takes precedence.',
        specialistId: 'aliased-bot',
        winnerPath: '/proj/.intent/specialists/review-bot.md',
      },
      {
        path: '/home/u/.claude/agents/shared-import.md',
        source: 'user',
        code: 'shadowed',
        message: 'Another definition with this name takes precedence.',
        specialistId: 'shared-import',
        winnerPath: '/proj/.claude/agents/shared-import.md',
      },
    ]);
  });

  it('omits empty importDiagnostics on the fast path', () => {
    const merged = mergeSpecialistCatalogs(
      { specialists: [makeDef({ id: 'developer', source: 'bundled' })], importDiagnostics: [] },
      { specialists: [] },
    );
    expect(merged.importDiagnostics).toBeUndefined();
  });

  it('breaks shared native alias ties by lexicographically smallest canonical id and omits empty winnerPath for bundled winners', () => {
    const merged = mergeSpecialistCatalogs(
      {
        specialists: [
          makeDef({
            id: 'shared-alias',
            source: 'user',
            importedFrom: 'claude-code',
            path: '/home/u/.claude/agents/shared-alias.md',
          }),
          makeDef({
            id: 'bundled-shadow',
            source: 'user',
            importedFrom: 'claude-code',
            path: '/home/u/.claude/agents/bundled-shadow.md',
          }),
          makeDef({
            id: 'bundled-native',
            source: 'bundled',
            aliases: ['bundled-shadow'],
          }),
        ],
      },
      {
        specialists: [
          makeDef({
            id: 'zeta',
            source: 'project',
            aliases: ['shared-alias'],
            path: '/proj/.intent/specialists/zeta.md',
          }),
          makeDef({
            id: 'alpha',
            source: 'project',
            aliases: ['shared-alias'],
            path: '/proj/.intent/specialists/alpha.md',
          }),
        ],
      },
    );

    expect(merged.importDiagnostics).toEqual([
      {
        path: '/home/u/.claude/agents/shared-alias.md',
        source: 'user',
        code: 'shadowed',
        message: 'Another definition with this name takes precedence.',
        specialistId: 'shared-alias',
        winnerPath: '/proj/.intent/specialists/alpha.md',
      },
      {
        path: '/home/u/.claude/agents/bundled-shadow.md',
        source: 'user',
        code: 'shadowed',
        message: 'Another definition with this name takes precedence.',
        specialistId: 'bundled-shadow',
      },
    ]);
  });

  it('caps combined importDiagnostics at 128 entries with a scan-limit sentinel', () => {
    const globalDiags = Array.from({ length: 127 }, (_, index) => ({
      path: `/home/u/.claude/agents/bad-${index}.md`,
      source: 'user' as const,
      code: 'invalid' as const,
      message: 'bad',
    }));
    const projectDiags = [
      {
        path: '/proj/.claude/agents/p1.md',
        source: 'project' as const,
        code: 'invalid' as const,
        message: 'bad project 1',
      },
      {
        path: '/proj/.claude/agents/p2.md',
        source: 'project' as const,
        code: 'invalid' as const,
        message: 'bad project 2',
      },
    ];
    const merged = mergeSpecialistCatalogs(
      { specialists: [], importDiagnostics: globalDiags },
      { specialists: [], importDiagnostics: projectDiags },
    );

    expect(merged.importDiagnostics).toHaveLength(128);
    expect(merged.importDiagnostics?.[127]).toEqual({
      path: '/proj/.claude/agents/p1.md',
      source: 'project',
      isDirectory: false,
      code: 'scan-limit',
      message: 'Further import problems were omitted. Fix the listed files and refresh.',
    });
  });

  it('flags full workspace fallback when a global specialist has missingSkills or a project override drops an alias that shadowed a user import', () => {
    const globalWithMissing = {
      specialists: [
        makeDef({
          id: 'user-claude',
          source: 'user',
          importedFrom: 'claude-code',
          missingSkills: ['project-skill'],
        }),
      ],
    };
    expect(hasGlobalMissingSkills(globalWithMissing)).toBe(true);
    expect(needsFullWorkspaceCatalogFallback(globalWithMissing, { specialists: [] })).toBe(true);

    // Daemon-shaped unscoped response where user native `developer` with alias `reviewer`
    // shadowed user Claude `reviewer` (so `reviewer` is omitted and appears only in importDiagnostics).
    const globalWithShadowedAlias = {
      specialists: [
        makeDef({
          id: 'developer',
          source: 'user',
          aliases: ['reviewer'],
          path: '/home/u/.intent/specialists/developer.md',
        }),
      ],
      importDiagnostics: [
        {
          path: '/home/u/.claude/agents/reviewer.md',
          source: 'user' as const,
          code: 'shadowed' as const,
          message: 'Another definition with this name takes precedence.',
          specialistId: 'reviewer',
          winnerPath: '/home/u/.intent/specialists/developer.md',
        },
      ],
    };
    // Inheriting the alias does NOT require a full fallback.
    expect(
      needsFullWorkspaceCatalogFallback(globalWithShadowedAlias, {
        specialists: [
          makeDef({
            id: 'developer',
            source: 'project',
            aliases: ['reviewer'],
            path: '/proj/.intent/specialists/developer.md',
          }),
        ],
      }),
    ).toBe(false);
    // Clearing or removing the alias CAN unshadow the discarded user Claude import -> fallback.
    expect(
      needsFullWorkspaceCatalogFallback(globalWithShadowedAlias, {
        specialists: [
          makeDef({
            id: 'developer',
            source: 'project',
            aliases: [],
            path: '/proj/.intent/specialists/developer.md',
          }),
        ],
      }),
    ).toBe(true);

    // Truncated diagnostics (scan-limit) hide whether a user import was shadowed -> treat as unknown.
    const globalWithScanLimit = {
      specialists: [
        makeDef({
          id: 'developer',
          source: 'user',
          aliases: ['reviewer'],
          path: '/home/u/.intent/specialists/developer.md',
        }),
      ],
      importDiagnostics: [
        {
          path: '/home/u/.claude/agents/reviewer.md',
          source: 'user' as const,
          isDirectory: false,
          code: 'scan-limit' as const,
          message: 'Further import problems were omitted. Fix the listed files and refresh.',
        },
      ],
    };
    expect(
      needsFullWorkspaceCatalogFallback(globalWithScanLimit, {
        specialists: [
          makeDef({
            id: 'developer',
            source: 'project',
            aliases: ['reviewer'],
            path: '/proj/.intent/specialists/developer.md',
          }),
        ],
      }),
    ).toBe(false);
    expect(
      needsFullWorkspaceCatalogFallback(globalWithScanLimit, {
        specialists: [
          makeDef({
            id: 'developer',
            source: 'project',
            aliases: [],
            path: '/proj/.intent/specialists/developer.md',
          }),
        ],
      }),
    ).toBe(true);
  });
});
