import { describe, expect, it } from 'vitest';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import type { Workspace } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import {
  withBackendDaemonMode,
  withLegacyPrincipal,
} from '../../../../test/fixtures/principal-state';
import {
  selectBackendDaemonMode,
  selectHidesHostCheckoutPaths,
  selectIsOrchestratorBackend,
  selectCanAdministerHost,
  selectCanCreateWorkspace,
  selectHostRole,
  selectCollaborationCapabilities,
} from './principal-selectors';
import type { ConnectionRecord } from '../connections/connections-types';
import {
  selectCanManageWorkspace,
  selectCanShareWorkspace,
  selectHidesAgentLifecycleActions,
  selectHidesOwnerWorkspaceActions,
  selectIsWorkspaceCollaborator,
  selectIsWorkspaceOwner,
  selectWorkspaceActionContext,
  selectWorkspaceUpdateContext,
} from '../workspace/workspace-selectors';
import { initialState as workspace } from '../workspace/workspace-slice';

describe('backend daemon mode', () => {
  it('is an orchestrator only when the admitted hello reports one', () => {
    const admitted = withLegacyPrincipal({ workspace });
    expect(selectBackendDaemonMode.select(admitted)).toBeNull();
    expect(selectIsOrchestratorBackend.select(admitted)).toBe(false);

    const orchestrator = withBackendDaemonMode(admitted, 'orchestrator');
    expect(selectBackendDaemonMode.select(orchestrator)).toBe('orchestrator');
    expect(selectIsOrchestratorBackend.select(orchestrator)).toBe(true);

    const regular = withBackendDaemonMode(admitted, 'regular');
    expect(selectIsOrchestratorBackend.select(regular)).toBe(false);
  });

  it('is unknown while the principal is not ready for the current connection', () => {
    const state = withBackendDaemonMode(withLegacyPrincipal({ workspace }), 'orchestrator');
    const loading = { ...state, principal: { ...state.principal, status: 'loading' as const } };
    expect(selectBackendDaemonMode.select(loading)).toBeNull();
    expect(selectIsOrchestratorBackend.select(loading)).toBe(false);
  });

  it('hides host checkout paths on cloud tenants and orchestrators even when principal snapshot is null', () => {
    const admitted = withLegacyPrincipal({ workspace });
    expect(selectHidesHostCheckoutPaths.select(admitted)).toBe(false);

    const cloudAdmittedNoMode = {
      ...admitted,
      connections: { ...admitted.connections, windowBackendId: 'cloud:tenant-1' },
    };
    expect(selectHidesHostCheckoutPaths.select(cloudAdmittedNoMode)).toBe(true);

    const cloudLoading = {
      ...cloudAdmittedNoMode,
      principal: { ...admitted.principal, status: 'loading' as const, snapshot: null },
    };
    expect(selectHidesHostCheckoutPaths.select(cloudLoading)).toBe(true);

    const savedOrchLoading = {
      ...admitted,
      connections: {
        ...admitted.connections,
        windowBackendId: 'remote-orch',
        connections: createCollection('id', [
          {
            id: 'remote-orch',
            label: 'Hub',
            host: 'orch.example',
            port: 443,
            fingerprint: '',
            isLocal: false,
            daemonMode: 'orchestrator',
          } satisfies ConnectionRecord,
        ]),
      },
      principal: { ...admitted.principal, status: 'loading' as const, snapshot: null },
    };
    expect(selectHidesHostCheckoutPaths.select(savedOrchLoading)).toBe(true);

    const savedOrchLiveRegular = withBackendDaemonMode(
      withLegacyPrincipal({ workspace, connections: savedOrchLoading.connections }),
      'regular',
    );
    expect(selectHidesHostCheckoutPaths.select(savedOrchLiveRegular)).toBe(false);
  });
});

describe('legacy authority and capability selectors', () => {
  it.each(['owner', 'guest'] as const)(
    'uses confirmed %s authority even with an empty workspace list',
    (role) => {
      const state = withLegacyPrincipal({ workspace }, role);
      expect(selectHostRole.select(state)).toBe(role);
      expect(selectCanCreateWorkspace.select(state)).toBe(role === 'owner');
      expect(selectCanAdministerHost.select(state)).toBe(role === 'owner');
      expect(selectCollaborationCapabilities.select(state)).toEqual({
        hostMembership: false,
        manageHostMembers: false,
        personalPairing: false,
        collaborationIdentity: false,
        authenticatedDevices: false,
      });
    },
  );

  it.each([
    { role: 'owner', myRole: 'owner', manage: true, share: true, owner: true },
    { role: 'owner', myRole: 'collaborator', manage: false, share: false, owner: false },
    { role: 'owner', myRole: undefined, manage: true, share: false, owner: false },
    { role: 'guest', myRole: 'owner', manage: true, share: true, owner: true },
    { role: 'guest', myRole: 'collaborator', manage: false, share: false, owner: false },
    { role: 'guest', myRole: undefined, manage: false, share: false, owner: false },
  ] as const)(
    'preserves supported legacy $role behavior for workspace role $myRole',
    ({ role, myRole, manage, share, owner }) => {
      const state = withLegacyPrincipal(
        {
          workspace: {
            ...workspace,
            workspaces: createCollection('id', [
              { id: WorkspaceId('workspace'), myRole } as Workspace,
            ]),
          },
        },
        role,
      );
      expect(selectCanManageWorkspace.select(state, 'workspace')).toBe(manage);
      // Scoped workspace ownership does not grant guest execution/lifecycle methods.
      const execution = role !== 'guest' && manage;
      expect(selectHidesAgentLifecycleActions.select(state, 'workspace')).toBe(!execution);
      expect(selectHidesOwnerWorkspaceActions.select(state, 'workspace')).toBe(!execution);
      expect(selectIsWorkspaceCollaborator.select(state, 'workspace')).toBe(!execution);
      expect(selectCanShareWorkspace.select(state, 'workspace')).toBe(share);
      expect(selectIsWorkspaceOwner.select(state, 'workspace')).toBe(owner);
    },
  );

  it.each(['owner', 'collaborator'] as const)(
    'keeps guest %s workspace.update rights separate from execution methods',
    (myRole) => {
      const state = withLegacyPrincipal(
        {
          workspace: {
            ...workspace,
            workspaces: createCollection('id', [
              { id: WorkspaceId('workspace'), myRole } as Workspace,
            ]),
          },
        },
        'guest',
      );
      expect(selectWorkspaceActionContext.select(state, 'workspace')).toBeNull();
      expect(
        selectWorkspaceUpdateContext.select(state, 'workspace', ['title', 'tags']),
      ).not.toBeNull();
      expect(
        selectWorkspaceUpdateContext.select(state, 'workspace', ['branch', 'baseCommitSha']) !==
          null,
      ).toBe(myRole === 'owner');
      const replacement = {
        ...state,
        connections: { ...state.connections, windowBackendId: 'replacement' },
      };
      expect(selectWorkspaceUpdateContext.select(replacement, 'workspace', ['title'])).toBeNull();
      expect(selectWorkspaceUpdateContext.select(replacement, 'workspace', ['branch'])).toBeNull();
    },
  );

  it('withholds cached authority immediately after a backend change, before hydration starts', () => {
    const state = withLegacyPrincipal({ workspace });
    expect(selectCanAdministerHost.select(state)).toBe(true);
    const changed = {
      ...state,
      connections: { ...state.connections, windowBackendId: 'another-host' },
    };
    expect(selectCanAdministerHost.select(changed)).toBe(false);
    expect(selectCanCreateWorkspace.select(changed)).toBe(false);
    expect(selectHidesAgentLifecycleActions.select(changed, 'missing')).toBe(true);
  });
});
