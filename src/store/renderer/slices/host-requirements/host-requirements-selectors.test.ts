/**
 * The onboarding requirements gate. Orchestrators and cloud tenants run
 * workspaces and agents on attached runners rather than on the head host, so
 * neither head Git nor head Node.js gates onboarding there.
 */
import { describe, expect, it } from 'vitest';
import type { StoreState } from '../../types';
import {
  withBackendDaemonMode,
  withLegacyPrincipal,
} from '../../../../test/fixtures/principal-state';
import {
  selectAllRequirementsMet,
  selectNodeRequired,
  selectSkipsHeadToolChecks,
} from './host-requirements-selectors';

function state(
  {
    git,
    node,
    checked = true,
    githubConnected = false,
  }: { git: boolean; node: boolean; checked?: boolean; githubConnected?: boolean },
  options: { daemonMode?: 'orchestrator' | 'regular'; backendId?: string } = {},
): StoreState {
  const base = withLegacyPrincipal({
    ...(options.backendId ? { connections: { windowBackendId: options.backendId } } : {}),
    githubAuth: {
      isAuthenticated: githubConnected,
      statusSettled: true,
      statusFailed: false,
    },
    gitlabAuth: {
      isConfigured: false,
      statusReady: true,
      statusFailed: false,
    },
    hostRequirements: {
      git: { checked, available: git },
      node: { checked, ok: node },
      gh: { checked, available: false },
      checking: false,
      hasCheckedOnce: checked,
    },
  });
  return options.daemonMode ? withBackendDaemonMode(base, options.daemonMode) : base;
}

describe('selectAllRequirementsMet', () => {
  it.each([undefined, 'regular'] as const)(
    'needs git and Node.js on a regular daemon (%s)',
    (daemonMode) => {
      expect(
        selectSkipsHeadToolChecks.select(state({ git: true, node: true }, { daemonMode })),
      ).toBe(false);
      expect(selectNodeRequired.select(state({ git: true, node: true }, { daemonMode }))).toBe(
        true,
      );
      expect(
        selectAllRequirementsMet.select(state({ git: true, node: false }, { daemonMode })),
      ).toBe(false);
      expect(
        selectAllRequirementsMet.select(state({ git: false, node: true }, { daemonMode })),
      ).toBe(false);
      expect(
        selectAllRequirementsMet.select(state({ git: true, node: true }, { daemonMode })),
      ).toBe(true);
    },
  );

  it('requires neither head git nor Node.js on an orchestrator, even with a forge connected', () => {
    const orchestrator = state(
      { git: false, node: false, checked: false, githubConnected: true },
      { daemonMode: 'orchestrator', backendId: 'orch-host' },
    );
    expect(selectSkipsHeadToolChecks.select(orchestrator)).toBe(true);
    expect(selectNodeRequired.select(orchestrator)).toBe(false);
    expect(selectAllRequirementsMet.select(orchestrator)).toBe(true);
  });

  it.each([undefined, 'regular', 'orchestrator'] as const)(
    'requires neither head git nor Node.js on a cloud tenant (daemonMode=%s)',
    (daemonMode) => {
      const cloud = state(
        { git: false, node: false, checked: false, githubConnected: true },
        { daemonMode, backendId: 'cloud:tenant-1' },
      );
      expect(selectSkipsHeadToolChecks.select(cloud)).toBe(true);
      expect(selectNodeRequired.select(cloud)).toBe(false);
      expect(selectAllRequirementsMet.select(cloud)).toBe(true);
    },
  );

  it('keeps head checks required on partial stores missing connections and principal', () => {
    const partial = {
      hostRequirements: {
        git: { checked: false, available: false },
        node: { checked: false, ok: false },
        gh: { checked: false, available: false },
        checking: false,
        hasCheckedOnce: false,
      },
    } as unknown as StoreState;
    expect(selectSkipsHeadToolChecks.select(partial)).toBe(false);
    expect(selectNodeRequired.select(partial)).toBe(true);
    expect(selectAllRequirementsMet.select(partial)).toBe(false);
  });

  it('updates requirements cleanly when switching between regular, orchestrator, and cloud connections', () => {
    const regularMissing = state(
      { git: false, node: false, githubConnected: true },
      { daemonMode: 'regular', backendId: 'local' },
    );
    expect(selectAllRequirementsMet.select(regularMissing)).toBe(false);

    const switchedToOrchestrator = state(
      { git: false, node: false, checked: false, githubConnected: true },
      { daemonMode: 'orchestrator', backendId: 'orch-host' },
    );
    expect(selectAllRequirementsMet.select(switchedToOrchestrator)).toBe(true);
    expect(selectNodeRequired.select(switchedToOrchestrator)).toBe(false);

    const switchedToCloud = state(
      { git: false, node: false, checked: false, githubConnected: true },
      { daemonMode: 'regular', backendId: 'cloud:tenant-1' },
    );
    expect(selectAllRequirementsMet.select(switchedToCloud)).toBe(true);
    expect(selectNodeRequired.select(switchedToCloud)).toBe(false);

    const switchedBackToRegular = state(
      { git: false, node: false, checked: false, githubConnected: true },
      { daemonMode: 'regular', backendId: 'local' },
    );
    expect(selectSkipsHeadToolChecks.select(switchedBackToRegular)).toBe(false);
    expect(selectNodeRequired.select(switchedBackToRegular)).toBe(true);
    expect(selectAllRequirementsMet.select(switchedBackToRegular)).toBe(false);
  });
});
