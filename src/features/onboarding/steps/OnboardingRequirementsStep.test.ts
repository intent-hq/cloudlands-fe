/**
 * @vitest-environment jsdom
 *
 * OnboardingRequirementsStep — the pre-onboarding requirements gate UI.
 * Covers: the quiet first-check posture, the blocked posture with per-tool
 * cards and platform-aware install guidance (daemon host.os mirrored into
 * daemonHealth.stats from the system.status poll), copy-to-clipboard, docs
 * link-outs, the "Check again" affordance, and focus/visibility re-check
 * dispatches.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/svelte';

import type { HostRequirementsState } from '$store/renderer/slices/host-requirements/host-requirements-types';
import { MINIMUM_NODE_VERSION } from '$shared/constants/auggie';
import { parseProtocolVersion } from '$shared/protocol-version';

const mocks = vi.hoisted(() => {
  const dispatch = vi.fn();
  const hostRequirements: { value: unknown } = { value: null };
  const daemonHealthStats: { value: unknown } = { value: null };
  const handleLink = vi.fn(() => Promise.resolve(true));
  const extraState: { value: Record<string, unknown> } = { value: {} };
  return { dispatch, hostRequirements, daemonHealthStats, handleLink, extraState };
});

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({
    state: () => ({
      hostRequirements: mocks.hostRequirements.value,
      daemonHealth: { stats: mocks.daemonHealthStats.value },
      ...mocks.extraState.value,
    }),
    dispatch: mocks.dispatch,
  });
});

vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default,
}));

vi.mock('$features/navigation/link-handler', () => ({
  handleLink: mocks.handleLink,
}));

import OnboardingRequirementsStep from './OnboardingRequirementsStep.svelte';
import { withBackendDaemonMode, withLegacyPrincipal } from '../../../test/fixtures/principal-state';
import type { StoreState } from '$store/renderer/types';

/** An admitted orchestrator or cloud backend, keeping the scene's daemon-host stats. */
function backendState(options: {
  daemonMode?: 'orchestrator' | 'regular';
  backendId?: string;
}): Partial<StoreState> {
  const base = withLegacyPrincipal(
    options.backendId ? { connections: { windowBackendId: options.backendId } } : {},
  );
  const state = options.daemonMode ? withBackendDaemonMode(base, options.daemonMode) : base;
  return {
    principal: state.principal,
    connections: state.connections,
    workspaceEvents: state.workspaceEvents,
    daemonHealth: { ...state.daemonHealth, stats: mocks.daemonHealthStats.value },
  } as Partial<StoreState>;
}

const uncheckedState = (): HostRequirementsState => ({
  git: { checked: false, available: false },
  node: { checked: false, ok: false },
  gh: { checked: false, available: false },
  checking: true,
  hasCheckedOnce: false,
});

const failedState = (): HostRequirementsState => ({
  git: { checked: true, available: false },
  node: { checked: true, ok: false },
  gh: { checked: true, available: false },
  checking: false,
  hasCheckedOnce: true,
});

const metState = (): HostRequirementsState => ({
  git: { checked: true, available: true, version: 'git version 2.44.0' },
  node: { checked: true, ok: true, version: '22.4.0' },
  gh: { checked: true, available: true, version: '2.62.0' },
  checking: false,
  hasCheckedOnce: true,
});

const findButton = (root: HTMLElement, label: string) =>
  Array.from(root.querySelectorAll('button')).find((b) => (b.textContent ?? '').includes(label));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.extraState.value = {};
  mocks.hostRequirements.value = failedState();
  // Default: daemon reports a macOS host (system.status host.os mirrored
  // into daemonHealth.stats by its polling service).
  mocks.daemonHealthStats.value = {
    os: 'macos',
    arch: 'aarch64',
    clients: 1,
    agents: 0,
    listenMode: 'uds',
  };
});

describe('OnboardingRequirementsStep', () => {
  it('dispatches ensureHostRequirementsChecked on mount', async () => {
    render(OnboardingRequirementsStep);
    await waitFor(() =>
      expect(mocks.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'hostRequirements/ensureHostRequirementsChecked' }),
      ),
    );
  });

  it('shows the quiet checking posture until the first check group settles', () => {
    mocks.hostRequirements.value = uncheckedState();
    const { container } = render(OnboardingRequirementsStep);
    expect(container.querySelector('[data-testid="requirements-step-checking"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="requirements-step-results"]')).toBeNull();
  });

  it('renders per-tool failure cards with platform-aware install commands (macos)', async () => {
    const { container } = render(OnboardingRequirementsStep);

    const gitCard = container.querySelector('[data-testid="requirement-git"]');
    expect(gitCard).toBeTruthy();
    expect(gitCard!.textContent).toContain("wasn't found");
    await waitFor(() => expect(gitCard!.textContent).toContain('xcode-select --install'));

    const nodeCard = container.querySelector('[data-testid="requirement-node"]');
    expect(nodeCard).toBeTruthy();
    // Major-only display form derived from MINIMUM_NODE_VERSION ("22+"),
    // never the full "22.0.0+" string.
    expect(nodeCard!.textContent).toContain(`Node.js ${MINIMUM_NODE_VERSION.split('.')[0]}+`);
    expect(nodeCard!.textContent).not.toContain(`${MINIMUM_NODE_VERSION}+`);
    await waitFor(() => expect(nodeCard!.textContent).toContain('brew install node'));
  });

  it('shows the installed-but-too-old node message with the probed version', () => {
    mocks.hostRequirements.value = {
      ...failedState(),
      node: { checked: true, ok: false, version: '18.19.0' },
    };
    const { container } = render(OnboardingRequirementsStep);
    const nodeCard = container.querySelector('[data-testid="requirement-node"]');
    expect(nodeCard!.textContent).toContain(`Node.js ${MINIMUM_NODE_VERSION.split('.')[0]}+`);
    expect(nodeCard!.textContent).toContain('You have 18.19.0 installed');
  });

  it('falls back to docs-link-only guidance when host.os is unavailable', () => {
    mocks.daemonHealthStats.value = null;
    const { container } = render(OnboardingRequirementsStep);
    expect(container.textContent).not.toContain('xcode-select');
    expect(findButton(container, 'Install git')).toBeTruthy();
    expect(findButton(container, 'Install Node.js')).toBeTruthy();
  });

  it('copies the install command to the clipboard on click', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.assign(navigator, { clipboard: { writeText } });
    const { container } = render(OnboardingRequirementsStep);
    await waitFor(() => expect(container.textContent).toContain('xcode-select --install'));

    await fireEvent.click(findButton(container, 'xcode-select --install')!);
    expect(writeText).toHaveBeenCalledWith('xcode-select --install');
  });

  it('opens the docs link externally', async () => {
    const { container } = render(OnboardingRequirementsStep);
    await waitFor(() => expect(container.textContent).toContain('xcode-select --install'));
    await fireEvent.click(findButton(container, 'Install git')!);
    expect(mocks.handleLink).toHaveBeenCalledWith('https://git-scm.com/downloads/mac', {});
  });

  it('"Check again" dispatches checkHostRequirementsRequested', async () => {
    const { container } = render(OnboardingRequirementsStep);
    await fireEvent.click(findButton(container, 'Check again')!);
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'hostRequirements/checkHostRequirementsRequested' }),
    );
  });

  it('re-checks on window focus and on visibilitychange while visible', async () => {
    render(OnboardingRequirementsStep);
    mocks.dispatch.mockClear();

    window.dispatchEvent(new Event('focus'));
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'hostRequirements/checkHostRequirementsRequested' }),
    );

    mocks.dispatch.mockClear();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'hostRequirements/checkHostRequirementsRequested' }),
    );
  });

  it('stops re-checking after unmount', async () => {
    const { unmount } = render(OnboardingRequirementsStep);
    unmount();
    mocks.dispatch.mockClear();
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('renders success rows with versions when requirements are met', () => {
    mocks.hostRequirements.value = metState();
    const { container } = render(OnboardingRequirementsStep);
    expect(container.textContent).toContain('git version 2.44.0');
    expect(container.textContent).toContain('v22.4.0');
    expect(container.textContent).not.toContain("wasn't found");
  });

  it('renders the gh row with its version when gh is available', () => {
    mocks.hostRequirements.value = metState();
    const { container } = render(OnboardingRequirementsStep);
    const ghCard = container.querySelector('[data-testid="requirement-gh"]');
    expect(ghCard!.textContent).toContain('GitHub CLI');
    expect(ghCard!.textContent).toContain('2.62.0');
    expect(ghCard!.textContent).toContain('Optional');
  });

  it('shows the informational gh-missing description without gating the step', () => {
    // gh missing while git + node are met: the gh row explains itself but the
    // results posture is unchanged (no failure card, no gate).
    mocks.hostRequirements.value = { ...metState(), gh: { checked: true, available: false } };
    const { container } = render(OnboardingRequirementsStep);
    const ghCard = container.querySelector('[data-testid="requirement-gh"]');
    expect(ghCard!.textContent).toContain("The GitHub CLI (gh) wasn't found");
    expect(container.textContent).toContain('git version 2.44.0');
    expect(container.textContent).toContain('v22.4.0');
  });

  describe('Git not required without a forge (Labs)', () => {
    function noForgeLabs(options: { github?: boolean } = {}) {
      mocks.daemonHealthStats.value = {
        ...(mocks.daemonHealthStats.value as object),
        // fixture-protocol-version: plain-folder creation gate (15.3 accepts plainFolder)
        protocolVersion: parseProtocolVersion('15.3'),
      };
      mocks.extraState.value = {
        userPreferences: { labsPlainFolderWorkspacesEnabled: true },
        githubAuth: { isAuthenticated: options.github ?? false, statusSettled: true },
        gitlabAuth: { isConfigured: false, statusReady: true },
      };
    }

    it('labels a missing Git optional and keeps the install guidance', async () => {
      noForgeLabs();
      const { container } = render(OnboardingRequirementsStep);
      const gitCard = container.querySelector('[data-testid="requirement-git"]')!;
      expect(gitCard.textContent).toContain('Optional');
      expect(gitCard.textContent).toContain('only needed for git workspaces');
      expect(gitCard.textContent).not.toContain('Git is required');
      await waitFor(() => expect(gitCard.textContent).toContain('xcode-select --install'));
    });

    it('keeps Git required with a forge connected', () => {
      noForgeLabs({ github: true });
      const { container } = render(OnboardingRequirementsStep);
      const gitCard = container.querySelector('[data-testid="requirement-git"]')!;
      expect(gitCard.textContent).toContain('Git is required');
      expect(gitCard.textContent).not.toContain('Optional');
    });

    it('keeps Git required with Labs off', () => {
      const { container } = render(OnboardingRequirementsStep);
      const gitCard = container.querySelector('[data-testid="requirement-git"]')!;
      expect(gitCard.textContent).toContain('Git is required');
    });
  });

  describe('on orchestrators and cloud tenants', () => {
    it.each([
      {
        label: 'orchestrator',
        options: { daemonMode: 'orchestrator' as const, backendId: 'orch-host' },
      },
      {
        label: 'cloud tenant',
        options: { daemonMode: 'regular' as const, backendId: 'cloud:tenant-1' },
      },
    ])(
      'skips head tool cards and checking copy on a $label while still settling the check',
      async ({ options }) => {
        mocks.extraState.value = backendState(options);
        const { container } = render(OnboardingRequirementsStep);

        await waitFor(() =>
          expect(mocks.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'hostRequirements/ensureHostRequirementsChecked' }),
          ),
        );
        expect(container.querySelector('[data-testid="requirements-step-checking"]')).toBeNull();
        expect(container.querySelector('[data-testid="requirements-step-results"]')).toBeNull();
        expect(container.querySelector('[data-testid="requirement-git"]')).toBeNull();
        expect(container.querySelector('[data-testid="requirement-node"]')).toBeNull();
        expect(container.querySelector('[data-testid="requirement-gh"]')).toBeNull();
        expect(findButton(container, 'Install git')).toBeUndefined();
        expect(findButton(container, 'Install Node.js')).toBeUndefined();
      },
    );
  });
});
