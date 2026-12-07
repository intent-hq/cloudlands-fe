/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '$shared/types';
import { WorkspaceId } from '$shared/types/branded-ids';
import { createMockWorkspace } from '../../../../test/factories/workspace.factory';
import { store } from '$store/renderer/store';
import AutomaticInputDetails from '../AutomaticInputDetails.svelte';

const { handleLink } = vi.hoisted(() => ({ handleLink: vi.fn() }));
vi.mock('$features/navigation/link-handler', () => ({ handleLink, openLinkInApp: vi.fn() }));

const workspace = createMockWorkspace({ id: WorkspaceId('automatic-input-owner') });
const automaticMessage = (
  id: string,
  body: string,
  metadata: AgentMessage['metadata'],
): AgentMessage => ({
  id,
  role: 'user',
  timestamp: '2026-12-03T18:00:00Z',
  contentBlocks: [{ type: 'text', text: body }],
  metadata,
});

beforeAll(() => store.init());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('opened automatic input details', () => {
  it('shows script metadata without exposing its transport instructions or result JSON', async () => {
    const body =
      'Script Verify release (release-script) run release-run: finished. Monitoring ended. Read available output with ws.script.output("release-script"). Result: {"outcome":"failed","exitCode":1}.';
    const message = automaticMessage('script-input', body, {
      type: 'script_monitor_wake',
      source: 'system',
      workspaceId: workspace.id,
      scriptName: 'Verify release',
      scriptId: 'release-script',
      runId: 'release-run',
      monitorId: 'release-monitor',
      reason: 'finished',
      result: { outcome: 'failed', exitCode: 1, stoppedAt: '2026-12-03T18:00:00Z' },
    });
    const original = structuredClone(message);
    render(AutomaticInputDetails, { props: { message, workspace } });

    expect(
      document.body.contains(await screen.findByRole('heading', { name: 'Verify release' })),
    ).toBe(true);
    expect(document.body.contains(screen.getByText(/^failed$/i))).toBe(true);
    expect(document.body.textContent).not.toContain('ws.script.output');
    expect(document.body.textContent).not.toContain('release-run');
    expect(document.body.textContent).not.toContain('{"outcome":"failed","exitCode":1}');
    expect(screen.queryByTestId('automated-wake-toggle')).toBeNull();
    expect(message.contentBlocks).toEqual([{ type: 'text', text: body }]);
    expect(message).toEqual(original);
    expect(handleLink).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'shows the metadata-derived hook state when still active is %s without exposing transport text',
    async (hookStillActive) => {
      const body =
        '[Background hook "Watch release"] Inspect ws.hook.get("hook-release") and re-arm with ws.hook.schedule. Result: {"internal":"hook-transport"}';
      const message = automaticMessage('hook-input', body, {
        type: 'hook_wake',
        hookId: 'hook-release',
        hookName: 'Watch release',
        reason: 'dispatched',
        hookStillActive,
      });
      const original = structuredClone(message);
      const { container } = render(AutomaticInputDetails, { props: { message, workspace } });
      expect(
        document.body.contains(await screen.findByRole('heading', { name: 'Watch release' })),
      ).toBe(true);
      expect(container.textContent).toContain(
        hookStillActive ? 'will continue to run' : 'is now retired',
      );
      expect(container.textContent).not.toContain('ws.hook.');
      expect(container.textContent).not.toContain('hook-transport');
      expect(container.textContent).not.toContain('hook-release');
      expect(message).toEqual(original);
    },
  );

  it.each([
    ['failed', true],
    ['dispatched', false],
  ] as const)(
    'shows a %s hook its own authored message and the matching state',
    async (reason, failed) => {
      const authored = 'The deployment check failed.';
      const body = `[Background hook "Deployment check"] ${authored}\n\nInspect ws.hook.get("deploy") and re-arm with ws.hook.schedule.`;
      const message = automaticMessage('hook-authored', body, {
        type: 'hook_wake',
        hookId: 'deploy',
        hookName: 'Deployment check',
        reason,
      });
      const { container } = render(AutomaticInputDetails, { props: { message, workspace } });
      expect(
        document.body.contains(await screen.findByRole('heading', { name: 'Deployment check' })),
      ).toBe(true);
      // Authored text stays readable; daemon transport instructions do not.
      expect(document.body.contains(screen.getByText(authored))).toBe(true);
      expect(container.textContent).not.toContain('ws.hook.');
      if (failed) {
        expect(document.body.contains(screen.getByText(/^failed$/i))).toBe(true);
        expect(container.textContent).not.toContain('woke the agent');
        expect(container.querySelector('[data-recorded-update-failure]')).not.toBeNull();
      } else {
        expect(container.textContent).toContain('woke the agent');
        expect(container.querySelector('[data-recorded-update-failure]')).toBeNull();
      }
    },
  );

  it('reveals an agent message body immediately without an attribution disclosure', async () => {
    const body = 'Verification found the import cycle in src/release.ts.';
    const message = automaticMessage('agent-input', body, {
      type: 'agent_message',
      fromAgentId: 'agent-reviewer',
      fromAgentName: 'Reviewer',
    });
    render(AutomaticInputDetails, { props: { message, workspace } });

    expect(document.body.contains(await screen.findByText(body))).toBe(true);
    expect(screen.queryByTestId('agent-message-toggle')).toBeNull();
    expect(message.contentBlocks).toEqual([{ type: 'text', text: body }]);
  });

  it('preserves authored markdown and API or JSON code while removing only its daemon sender header', async () => {
    const sender = 'agent-9d5ff321-9379-4adb-b22a-e0612f246b15';
    const header = `[MESSAGE FROM AGENT Reviewer (${sender})]`;
    const code = 'await ws.note.read("spec");\nconst result = {"status":"ready"};';
    const authored = `### Example workflow\n\nInspect the returned task payload.\n\n\`\`\`javascript\n${code}\n\`\`\``;
    const message = automaticMessage('authored-code', `${header}\n\n${authored}`, {
      type: 'agent_message',
      fromAgentId: sender,
      fromAgentName: 'Reviewer',
    });
    const original = structuredClone(message);
    const { container } = render(AutomaticInputDetails, { props: { message, workspace } });
    expect(
      document.body.contains(await screen.findByRole('heading', { name: 'Example workflow' })),
    ).toBe(true);
    await waitFor(() => {
      expect(container.textContent).toContain('Inspect the returned task payload.');
      expect(container.textContent).toContain('ws.note.read("spec")');
      expect(container.textContent).toContain('{"status":"ready"}');
    });
    expect(container.textContent).not.toContain('[MESSAGE FROM AGENT');
    expect(container.textContent).not.toContain(sender);
    expect(message).toEqual(original);
  });

  it('exposes a delivered completion report without expanding a subscription card', async () => {
    const report = 'The release check found an unresolved dependency.';
    const envelope =
      '[WORKSPACE EVENTS] Child agent Reviewer completed. NOTE: this wake consumed your one-shot watch. Use ws.agent.readConversation("agent-reviewer"). {"deliveryId":"notification-envelope"}';
    const message = automaticMessage('agent-report', envelope, {
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['agent:idle'],
      events: [
        {
          type: 'agent:idle',
          timestamp: '2026-12-03T18:00:00Z',
          data: {
            agentId: 'agent-reviewer',
            agentName: 'Reviewer',
            completionReport: report,
          },
        },
      ],
    });
    render(AutomaticInputDetails, { props: { message, workspace } });

    expect(document.body.contains(await screen.findByText(report))).toBe(true);
    expect(screen.queryByTestId('event-wakeup-summary')).toBeNull();
    expect(document.body.textContent).not.toContain('[WORKSPACE EVENTS]');
    expect(document.body.textContent).not.toContain('one-shot watch');
    expect(document.body.textContent).not.toContain('ws.agent.readConversation');
    expect(document.body.textContent).not.toContain('notification-envelope');
    expect(message.contentBlocks).toEqual([{ type: 'text', text: envelope }]);
    expect(handleLink).not.toHaveBeenCalled();
  });

  const targets = [
    {
      provider: 'github',
      instanceBaseUrl: 'https://github.com',
      projectPath: 'acme/widgets',
      kind: 'pull-request',
      url: 'https://github.com/acme/widgets/pull/232',
    },
    {
      provider: 'gitlab',
      instanceBaseUrl: 'https://forge.example/gitlab',
      projectPath: 'team/widgets',
      kind: 'merge-request',
      url: 'https://forge.example/gitlab/team/widgets/-/merge_requests/232',
    },
  ] as const;

  it.each(targets)(
    'opens the canonical $provider review URL in the owning workspace',
    async (target) => {
      const body = `[PR monitor ${target.projectPath}#232] 1 change detected:\n- +1 conversation comment (5 total)\n\nWhere the PR stands now:\nRead ws.pr.snapshot(232). {"transport":"review-envelope"}`;
      const message = automaticMessage('review-input', body, {
        type: 'pr_monitor_wake',
        monitorId: 'review-monitor',
        repo: target.projectPath,
        prNumber: 232,
        url: target.url,
        resource: {
          repository: {
            provider: target.provider,
            instanceBaseUrl: target.instanceBaseUrl,
            projectPath: target.projectPath,
          },
          kind: target.kind,
          number: 232,
        },
      });
      render(AutomaticInputDetails, { props: { message, workspace } });
      const open = await screen.findByRole('button', { name: /^Open (?:PR|MR)$/i });
      expect(document.body.contains(await screen.findByRole('heading', { name: /232/ }))).toBe(
        true,
      );
      expect(document.body.textContent).not.toContain('ws.pr.snapshot');
      expect(document.body.textContent).not.toContain('review-envelope');
      expect(document.body.textContent).not.toContain('Where the PR stands now:');
      expect(message.contentBlocks).toEqual([{ type: 'text', text: body }]);
      await fireEvent.click(open);

      expect(handleLink).toHaveBeenCalledExactlyOnceWith(
        target.url,
        expect.objectContaining({
          workspaceId: workspace.id,
          forceExternal: true,
        }),
      );
    },
  );

  it('does not invent an external URL for an unavailable qualified review', async () => {
    const body =
      'The monitored review is temporarily unavailable. Retry ws.pr.snapshot(232). {"transport":"restricted-review-envelope"}';
    const message = automaticMessage('unavailable-input', body, {
      type: 'pr_monitor_wake',
      monitorId: 'unavailable-monitor',
      repo: 'team/widgets',
      prNumber: 232,
      resource: {
        repository: {
          provider: 'gitlab',
          instanceBaseUrl: 'https://forge.example/gitlab',
          projectPath: 'team/widgets',
        },
        kind: 'merge-request',
        number: 232,
      },
      monitorAvailability: { state: 'restricted' },
    });
    render(AutomaticInputDetails, { props: { message, workspace } });

    expect(document.body.contains(await screen.findByRole('heading', { name: /232/ }))).toBe(true);
    expect(document.body.textContent).not.toContain('ws.pr.snapshot');
    expect(document.body.textContent).not.toContain('restricted-review-envelope');
    expect(message.contentBlocks).toEqual([{ type: 'text', text: body }]);
    for (const open of screen.queryAllByRole('button', { name: /^Open (?:PR|MR)$/i })) {
      expect((open as HTMLButtonElement).disabled).toBe(true);
      await fireEvent.click(open);
    }
    expect(handleLink).not.toHaveBeenCalled();
  });
});
