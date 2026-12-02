/**
 * @vitest-environment jsdom
 *
 * ToolDetails must never expand to an empty container: when parsedResult is
 * rich-typed (e.g. 'confirmation') but has no renderable content, it must fall
 * back to sanitized input/output under the parent disclosure, without adding a
 * redundant completion state or nested disclosure.
 */
import { render, cleanup, screen } from '@testing-library/svelte';
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  return createAppStoreMockModule({ state: () => ({}), dispatch: vi.fn() });
});

vi.mock('svelte-fa', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));

vi.mock('$features/file-tracking/components/diff', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$features/file-tracking/components/diff')>()),
  DiffViewer: (await import('./mocks/SlotOnly.svelte')).default,
}));

vi.mock('$lib/components/editor/MarkdownRenderer.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));

vi.mock('$lib/components/editor/CodeBlock.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));

vi.mock('../AgentCard.svelte', async () => ({
  default: (await import('./mocks/SlotOnly.svelte')).default,
}));

vi.mock('$features/agent/components/agent-avatar/AgentAvatar.svelte', async () => ({
  default: (await import('./mocks/AgentAvatar.svelte')).default,
}));

import ToolDetails from '../ToolDetails.svelte';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ToolDetails empty rich-result fallback', () => {
  it('renders fallback input and output inline under the parent disclosure', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: {
          code: 'await ws.app.question.ask({ question: "Pick one" })',
          summary: 'Ask the user a clarifying question',
        },
        result: { ok: true, attachmentId: 'att-1', message: 'Question queued' },
        parsedResult: { type: 'confirmation' as const, content: undefined },
        isError: false,
      },
    });

    expect(container.textContent).not.toContain('Completed');
    expect(container.textContent).not.toContain('Raw');
    expect(container.querySelector('details')).toBeNull();
    expect(container.querySelector('summary')).toBeNull();
    expect(container.querySelector('[data-tool-detail-section="input"]')?.textContent).toContain(
      'Ask the user a clarifying question',
    );
    expect(container.querySelector('[data-tool-detail-section="output"]')?.textContent).toContain(
      'Question queued',
    );
  });

  it('shows input details without a redundant completion label', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: {
          code: 'await ws.app.question.ask({ question: "Pick one" })',
          summary: 'Ask the user',
        },
        result: undefined,
        parsedResult: { type: 'confirmation' as const, content: undefined },
        isError: false,
      },
    });

    expect(container.textContent).toContain('Ask the user');
    expect(container.querySelector('[data-tool-detail-section="input"]')).toBeTruthy();
    expect(container.textContent).not.toContain('Completed');
  });

  it('never renders an empty details container for a rich-typed parsedResult', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: {},
        result: undefined,
        parsedResult: { type: 'confirmation' as const, content: undefined },
        isError: false,
      },
    });

    expect(container.querySelector('details')).toBeNull();
    expect(container.textContent).not.toContain('Completed');
  });

  it('falls back to input details + raw result for a bare browser parsedResult', () => {
    // parseBrowserResult returns { type: 'browser' } with no renderable fields
    // when the result is falsy or its text is unextractable (e.g. object payload)
    const { container } = render(ToolDetails, {
      props: {
        input: { code: 'await ws.browser.exec([{ action: "navigate" }])', summary: 'Navigate' },
        result: { ok: true, detail: 'persisted object payload' },
        parsedResult: { type: 'browser' as const },
        isError: false,
      },
    });

    expect(container.textContent).toContain('Navigate');
    expect(container.textContent).toContain('persisted object payload');
  });

  it('falls back to input details + raw result for a bare figma parsedResult', () => {
    // parseFigmaResult returns { type: 'figma' } when the result carries no
    // images and no extractable text
    const { container } = render(ToolDetails, {
      props: {
        input: { nodeId: '1:23' },
        result: { nodes: 3 },
        parsedResult: { type: 'figma' as const },
        isError: false,
      },
    });

    expect(container.textContent).toContain('1:23');
    expect(container.textContent).toContain('"nodes": 3');
  });

  it('still renders confirmation content directly when present', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: { code: 'await ws.app.question.ask({})', summary: 'Ask' },
        result: 'Question queued for the user',
        parsedResult: {
          type: 'confirmation' as const,
          content: 'Question queued for the user',
        },
        isError: false,
      },
    });

    expect(container.textContent).toContain('Question queued for the user');
  });
});

describe('ToolDetails screenshot sources', () => {
  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl2kAAAAASUVORK5CYII=';

  it('renders a real PNG browser screenshot with matching metadata', () => {
    render(ToolDetails, {
      props: {
        input: {},
        parsedResult: { type: 'browser' as const, screenshotBase64: pngBase64 },
      },
    });

    expect(screen.getByRole('img', { name: 'Browser screenshot' }).getAttribute('src')).toBe(
      `data:image/png;base64,${pngBase64}`,
    );
  });

  it('does not render unsafe browser screenshot URLs', () => {
    render(ToolDetails, {
      props: {
        input: {},
        parsedResult: { type: 'browser' as const, screenshotUrl: 'javascript:alert(1)' },
      },
    });

    expect(screen.queryByRole('img', { name: 'Browser screenshot' })).toBeNull();
  });

  it('preserves the existing Figma image MIME behavior', () => {
    render(ToolDetails, {
      props: {
        input: {},
        parsedResult: {
          type: 'figma' as const,
          figmaScreenshot: pngBase64,
          figmaScreenshotMimeType: 'image/png',
        },
      },
    });

    expect(screen.getByRole('img', { name: 'Figma design screenshot' }).getAttribute('src')).toBe(
      `data:image/png;base64,${pngBase64}`,
    );
  });
});

describe('ToolDetails pending (running) rendering', () => {
  it('shows the full multiline command for a pending terminal call without a result section', () => {
    const command = 'cd packages/cloudlands-fe && \\\n  pnpm vitest run \\\n  src/lib/tests';
    const { container } = render(ToolDetails, {
      props: {
        input: { command },
        result: undefined,
        parsedResult: null,
        isError: false,
        pending: true,
        isTerminal: true,
      },
    });

    const pre = container.querySelector('pre');
    expect(pre?.textContent).toBe(command);
    expect(container.textContent).not.toContain('Result');
    expect(container.textContent).not.toContain('No output');
  });

  it('shows all input fields for a pending non-terminal call carrying a command field', () => {
    // str-replace-editor is classified file-write but sends command: "str_replace";
    // without the terminal gate its pending view would collapse to "$ str_replace"
    const { container } = render(ToolDetails, {
      props: {
        input: {
          command: 'str_replace',
          path: 'src/lib/components/chat/ToolDetails.svelte',
          old_str_1: 'before text',
          new_str_1: 'after text',
        },
        result: undefined,
        parsedResult: null,
        isError: false,
        pending: true,
      },
    });

    expect(container.textContent).toContain('Input');
    expect(container.textContent).toContain('str_replace');
    expect(container.textContent).toContain('src/lib/components/chat/ToolDetails.svelte');
    expect(container.textContent).toContain('before text');
    expect(container.textContent).toContain('after text');
    expect(container.textContent).not.toContain('$ str_replace');
    expect(container.textContent).not.toContain('Result');
  });

  it('shows sanitized JSON input for a pending non-terminal call without a result section', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: { path: '/repo/src/file.ts', view_range: [1, 120] },
        result: undefined,
        parsedResult: null,
        isError: false,
        pending: true,
      },
    });

    expect(container.textContent).toContain('Input');
    expect(container.textContent).toContain('/repo/src/file.ts');
    expect(container.textContent).not.toContain('Result');
  });

  it('redacts secrets in a pending command while preserving line structure', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: { command: 'export API_KEY=abc123 && \\\n  ./deploy.sh' },
        result: undefined,
        parsedResult: null,
        isError: false,
        pending: true,
        isTerminal: true,
      },
    });

    const pre = container.querySelector('pre');
    expect(pre?.textContent).toContain('API_KEY=[redacted]');
    expect(pre?.textContent).toContain('\n  ./deploy.sh');
    expect(pre?.textContent).not.toContain('abc123');
  });
});

describe('ToolDetails code-search empty-state guard', () => {
  it('does not show "No results" above raw fallback content holding real matches', () => {
    // Regression for #3284: unparsed grep output fell into content while the
    // empty-snippets branch still rendered the "No results" label above it
    const { container } = render(ToolDetails, {
      props: {
        input: { pattern: 'isDefault' },
        result: 'src/a.ts:10:isDefault',
        parsedResult: {
          type: 'code-search' as const,
          snippets: [],
          content: 'raw grep output with thousands of matches',
        },
        isError: false,
      },
    });

    expect(container.textContent).not.toContain('No results');
  });

  it('shows "No results" for a genuinely empty search carrying a query echo', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: { pattern: 'TODO' },
        result: '',
        parsedResult: {
          type: 'code-search' as const,
          snippets: [],
          content: 'Search: TODO',
          noMatches: true,
        },
        isError: false,
      },
    });

    expect(container.textContent).toContain('No results');
  });

  it('shows "No results" when there are no snippets and no content', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: {},
        result: '',
        parsedResult: { type: 'code-search' as const, snippets: [] },
        isError: false,
      },
    });

    expect(container.textContent).toContain('No results');
  });

  it('renders snippet cards without the empty-state when snippets exist', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: { pattern: 'foo' },
        result: 'src/lib/a.ts:10:const foo = 1;',
        parsedResult: {
          type: 'code-search' as const,
          snippets: [{ path: 'src/lib/a.ts', content: '10: const foo = 1;', lineStart: 10 }],
        },
        isError: false,
      },
    });

    expect(container.textContent).toContain('a.ts');
    expect(container.textContent).not.toContain('No results');
  });
});

describe('ToolDetails batch delegate rendering', () => {
  it('renders a disposition summary instead of the "Agent spawned" label', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: {
          code: 'return await ws.agent.delegate({ tasks: ["n-1", "n-2", "n-3"] })',
          summary: 'Delegate batch',
        },
        result: '{"ok":true,"tasks":[]}',
        parsedResult: {
          type: 'delegate-task' as const,
          delegateBatch: {
            started: 2,
            held: 1,
            skipped: 1,
            errors: 0,
            startedRows: [
              { agentId: 'agent-1', agentName: 'Implementor #1' },
              { agentId: 'agent-2', agentName: 'Implementor #2' },
            ],
          },
        },
        isError: false,
      },
    });

    expect(container.textContent).toContain('2 started');
    expect(container.textContent).toContain('1 held');
    expect(container.textContent).toContain('1 skipped');
    expect(container.textContent).not.toContain('failed');
    expect(container.textContent).not.toContain('Agent spawned');
  });

  it('keeps the single-agent fallback label when no agent id was parsed', () => {
    const { container } = render(ToolDetails, {
      props: {
        input: {
          code: 'return await ws.agent.delegate({ taskNoteId: "n-1" })',
          summary: 'Delegate task',
        },
        result: 'ok',
        parsedResult: { type: 'delegate-task' as const, content: 'ok' },
        isError: false,
      },
    });

    expect(container.textContent).toContain('Agent spawned');
  });
});

it('renders the selected latest comment creator without borrowing another identity', () => {
  const latestAuthorIdentity = {
    provider: 'gitlab' as const,
    host: 'gitlab.example',
    externalUserId: '42',
  };
  const { container } = render(ToolDetails, {
    props: {
      input: {},
      parsedResult: {
        type: 'comment-list',
        commentThreads: [
          {
            threadId: 'known',
            commentCount: 2,
            status: 'open',
            latestAuthor: 'same',
            latestAuthorType: 'user',
            latestAuthorIdentity,
          },
          {
            threadId: 'unknown',
            commentCount: 1,
            status: 'open',
            latestAuthor: 'legacy',
            latestAuthorType: 'user',
          },
        ],
      },
    },
  });
  const labels = Array.from(container.querySelectorAll('[data-comment-author]')).map((el) =>
    el.getAttribute('aria-label'),
  );
  expect(labels).toHaveLength(2);
  expect(labels[0]).toContain('gitlab.example');
  expect(labels[0]).toContain('42');
  expect(labels[1]).toBe('legacy');
});
