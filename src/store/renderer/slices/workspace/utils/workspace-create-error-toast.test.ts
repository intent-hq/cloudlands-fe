import { describe, expect, it } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import { formatWorkspaceCreateErrorToast } from './workspace-create-error-toast';

describe('formatWorkspaceCreateErrorToast', () => {
  it('splits a daemon clone failure into a short title and stripped git detail', () => {
    const raw =
      "workspace.create clone failed (network): git clone failed: Cloning into 'clementos'... fatal: unable to access 'https://github.com/org/clementos.git/': Could not resolve host: github.com";

    expect(formatWorkspaceCreateErrorToast(raw)).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description:
        "git clone failed: Cloning into 'clementos'... fatal: unable to access 'https://github.com/org/clementos.git/': Could not resolve host: github.com",
    });
  });

  it('strips the internal workspace.create clone prefix across daemon categories', () => {
    for (const category of [
      'auth-required',
      'askpass-missing',
      'repo-not-found',
      'access-denied',
      'network',
      'destination-exists-non-empty',
      'path-invalid',
      'clone-failed',
    ]) {
      const toast = formatWorkspaceCreateErrorToast(
        `workspace.create clone failed (${category}): fatal: sample detail`,
      );
      expect(toast).toEqual({
        title: m.workspace_compactInitializer_createFailed_error(),
        description: 'fatal: sample detail',
      });
    }
  });

  it('collapses multiline git output into a single-spaced description', () => {
    const toast = formatWorkspaceCreateErrorToast(
      new Error(
        "workspace.create clone failed (network):\n  git clone failed:\n  Cloning into 'clementos'...\n  fatal: connection reset",
      ),
    );
    expect(toast).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description: "git clone failed: Cloning into 'clementos'... fatal: connection reset",
    });
  });

  it('keeps the original text when the clone prefix has no trailing detail', () => {
    expect(formatWorkspaceCreateErrorToast('workspace.create clone failed (network):   ')).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description: 'workspace.create clone failed (network):',
    });
  });

  it('preserves non-clone create error messages as the description', () => {
    expect(formatWorkspaceCreateErrorToast('cannot resolve base ref')).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description: 'cannot resolve base ref',
    });
    expect(
      formatWorkspaceCreateErrorToast(
        "Couldn't update main from origin: Permission denied (publickey)",
      ),
    ).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description: "Couldn't update main from origin: Permission denied (publickey)",
    });
  });

  it('omits description when the error is blank or duplicates the title', () => {
    expect(formatWorkspaceCreateErrorToast('')).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
    });
    expect(formatWorkspaceCreateErrorToast('   \n\t  ')).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
    });
    expect(formatWorkspaceCreateErrorToast(undefined)).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
    });
    expect(
      formatWorkspaceCreateErrorToast(m.workspace_compactInitializer_createFailed_error()),
    ).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
    });
    expect(formatWorkspaceCreateErrorToast(m.workspace_client_createFailed_error())).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
    });
  });
});

describe('formatWorkspaceCreateErrorToast on an Intent cloud tenant', () => {
  const cloudRefusal = Object.assign(
    new Error('this clone URL is not allowed for an Intent cloud tenant'),
    { data: { code: 'cloud-managed' } },
  );
  const noMachine = Object.assign(new Error('placement unavailable'), {
    data: { code: 'placement-unavailable', reason: 'no-agent-machine' },
  });
  const expected = {
    title: m.workspace_cloudTenant_needsMachine_title(),
    description: m.workspace_cloudTenant_needsMachine_description(),
  };

  it('explains that a repository workspace needs a machine or sandbox', () => {
    expect(formatWorkspaceCreateErrorToast(noMachine, { cloudTenant: true })).toEqual(expected);
  });

  it('keeps the daemon message for other cloud refusals, which a machine does not fix', () => {
    expect(formatWorkspaceCreateErrorToast(cloudRefusal, { cloudTenant: true })).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description: 'this clone URL is not allowed for an Intent cloud tenant',
    });
  });

  it('reads the code and reason a create result carries apart from its message', () => {
    expect(
      formatWorkspaceCreateErrorToast('placement unavailable', {
        cloudTenant: true,
        errorCode: 'placement-unavailable',
        errorReason: 'no-agent-machine',
      }),
    ).toEqual(expected);
    expect(
      formatWorkspaceCreateErrorToast('no capacity', {
        cloudTenant: true,
        errorCode: 'placement-unavailable',
        errorReason: 'no-capacity',
      }),
    ).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description: 'no capacity',
    });
  });

  it('keeps the generic toast on other connections and for other errors', () => {
    expect(formatWorkspaceCreateErrorToast(noMachine)).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description: 'placement unavailable',
    });
    expect(
      formatWorkspaceCreateErrorToast(new Error('fatal: other'), { cloudTenant: true }),
    ).toEqual({
      title: m.workspace_compactInitializer_createFailed_error(),
      description: 'fatal: other',
    });
  });
});
