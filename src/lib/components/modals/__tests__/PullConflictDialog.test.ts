/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { readable } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { warmImport } from '../../../../test/warm-import';
import {
  createAppStoreMock,
  createStoreMockModule,
} from '$store/renderer/utils/test-helpers/store-mock';

const dispatch = vi.fn();
const appStore = createAppStoreMock({ dispatch });

vi.mock('svelte-fa', async () => ({
  default: (await import('../../workspace/sidebar/__tests__/mocks/Fa.svelte')).default,
}));
vi.mock(
  '$store/renderer/slices/external-editors/external-editors-selectors',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/external-editors/external-editors-selectors')
    >()),
    selectInstalledEditorsFiltered: () => readable([]),
  }),
);
vi.mock(
  '$store/renderer/slices/external-editors/external-editors-slice',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('$store/renderer/slices/external-editors/external-editors-slice')
    >()),
    fetchEditors: () => ({ type: 'externalEditors/fetchEditors' }),
  }),
);
vi.mock('$store/renderer/store', () => createStoreMockModule(appStore));

warmImport(() => import('../../workspace/sidebar/__tests__/mocks/Fa.svelte'));
warmImport(() => import('./PullConflictDialogHarness.svelte'));
warmImport(() => import('../PullConflictDialog.svelte'));

const openDialog = async () => {
  const trigger = screen.getByRole('button', { name: 'Retry pull' });
  trigger.focus();
  await fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Pull Failed' });
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  return { trigger, dialog };
};

const expectDismissedOnce = async (trigger: HTMLElement, count = '1') => {
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getByLabelText('dialog state').textContent).toBe('closed');
  expect(screen.getByLabelText('pull error').textContent).toBe('cleared');
  expect(screen.getByLabelText('dismiss count').textContent).toBe(count);
  await waitFor(() => expect(document.activeElement).toBe(trigger));
};

describe('PullConflictDialog dismissal', () => {
  beforeEach(() => dispatch.mockClear());

  it('renders recognized conflict paths without dropping other diagnostics', async () => {
    const Dialog = (await import('../PullConflictDialog.svelte')).default;
    render(Dialog, {
      props: {
        open: true,
        static: true,
        staticData: { editors: [] },
        error:
          'CONFLICT (content): Merge conflict in src/file with spaces.ts\nfatal: unexpected failure',
      },
    });
    expect(screen.getByText('src/file with spaces.ts')).toBeTruthy();
    expect(screen.getByText('fatal: unexpected failure')).toBeTruthy();
  });

  it('closes from the X with mouse and touch activation exactly once per open', async () => {
    const Harness = (await import('./PullConflictDialogHarness.svelte')).default;
    render(Harness);

    const first = await openDialog();
    const mouseClose = screen.getByRole('button', { name: 'Close pull conflict dialog' });
    await fireEvent.pointerDown(mouseClose, { pointerType: 'mouse', button: 0 });
    await fireEvent.pointerUp(mouseClose, { pointerType: 'mouse', button: 0 });
    await fireEvent.click(mouseClose);
    await expectDismissedOnce(first.trigger);

    const second = await openDialog();
    const touchClose = screen.getByRole('button', { name: 'Close pull conflict dialog' });
    await fireEvent.pointerDown(touchClose, { pointerType: 'touch', button: 0 });
    await fireEvent.pointerUp(touchClose, { pointerType: 'touch', button: 0 });
    await fireEvent.click(touchClose);
    await expectDismissedOnce(second.trigger, '2');
  });

  it.each(['Enter', ' '])('uses the native close button activation path for %s', async (key) => {
    const Harness = (await import('./PullConflictDialogHarness.svelte')).default;
    render(Harness);

    const { trigger } = await openDialog();
    const close = screen.getByRole('button', { name: 'Close pull conflict dialog' });
    expect(close.tagName).toBe('BUTTON');
    close.focus();
    await fireEvent.keyDown(close, { key });
    await fireEvent.keyUp(close, { key });
    await fireEvent.click(close);

    await expectDismissedOnce(trigger);
  });

  it('keeps inside clicks contained and dismisses from Escape or the backdrop', async () => {
    const Harness = (await import('./PullConflictDialogHarness.svelte')).default;
    render(Harness);

    const first = await openDialog();
    await fireEvent.click(within(first.dialog).getByText('The branch has conflicting changes.'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByLabelText('dismiss count').textContent).toBe('0');

    await fireEvent.keyDown(first.dialog, { key: 'Escape' });
    await expectDismissedOnce(first.trigger);

    const second = await openDialog();
    const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!;
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fireEvent.pointerDown(overlay, {
      pointerType: 'mouse',
      button: 0,
      clientX: 10,
      clientY: 10,
    });
    await expectDismissedOnce(second.trigger, '2');
  });

  it('uses the top modal stack and marks the production dialog surface as non-draggable', async () => {
    const Harness = (await import('./PullConflictDialogHarness.svelte')).default;
    render(Harness);

    const { dialog } = await openDialog();
    const overlay = document.querySelector<HTMLElement>('[data-slot="dialog-overlay"]')!;
    expect(dialog.className).toContain('app-no-drag');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.querySelector('[data-pull-conflict-dialog]')).toBe(dialog);
    expect(overlay).toBeTruthy();
  });

  it('marks <body> only while the dialog is mounted so layering rules need no body :has() anchor', async () => {
    const Harness = (await import('./PullConflictDialogHarness.svelte')).default;
    render(Harness);
    expect(document.body.hasAttribute('data-pull-conflict-dialog-open')).toBe(false);

    const { trigger, dialog } = await openDialog();
    expect(document.body.hasAttribute('data-pull-conflict-dialog-open')).toBe(true);

    await fireEvent.keyDown(dialog, { key: 'Escape' });
    await expectDismissedOnce(trigger);
    await waitFor(() =>
      expect(document.body.hasAttribute('data-pull-conflict-dialog-open')).toBe(false),
    );
  });

  it.each([
    ['first', 0],
    ['second', 1],
  ])(
    'keeps the <body> marker until the last overlapping dialog unmounts (%s unmounts first)',
    async (_label, unmountFirst) => {
      const PullConflictDialog = (await import('../PullConflictDialog.svelte')).default;
      const props = { open: true, error: 'conflict', repoPath: '/tmp/example', branchName: 'main' };
      const first = render(PullConflictDialog, { props });
      const second = render(PullConflictDialog, { props });
      await waitFor(() =>
        expect(document.querySelectorAll('[data-pull-conflict-dialog]')).toHaveLength(2),
      );
      expect(document.body.hasAttribute('data-pull-conflict-dialog-open')).toBe(true);

      const [gone, survivor] = unmountFirst === 0 ? [first, second] : [second, first];
      gone.unmount();
      await waitFor(() =>
        expect(document.querySelectorAll('[data-pull-conflict-dialog]')).toHaveLength(1),
      );
      expect(document.body.hasAttribute('data-pull-conflict-dialog-open')).toBe(true);

      survivor.unmount();
      await waitFor(() =>
        expect(document.querySelectorAll('[data-pull-conflict-dialog]')).toHaveLength(0),
      );
      expect(document.body.hasAttribute('data-pull-conflict-dialog-open')).toBe(false);
    },
  );

  it('keeps the <body> marker through one dialog closing (outro) while another stays open', async () => {
    const PullConflictDialog = (await import('../PullConflictDialog.svelte')).default;
    const props = { open: true, error: 'conflict', repoPath: '/tmp/example', branchName: 'main' };
    const first = render(PullConflictDialog, { props });
    const second = render(PullConflictDialog, { props });
    await waitFor(() =>
      expect(document.querySelectorAll('[data-pull-conflict-dialog]')).toHaveLength(2),
    );

    await first.rerender({ ...props, open: false });
    await waitFor(() =>
      expect(document.querySelectorAll('[data-pull-conflict-dialog]')).toHaveLength(1),
    );
    expect(document.body.hasAttribute('data-pull-conflict-dialog-open')).toBe(true);

    await second.rerender({ ...props, open: false });
    await waitFor(() =>
      expect(document.querySelectorAll('[data-pull-conflict-dialog]')).toHaveLength(0),
    );
    expect(document.body.hasAttribute('data-pull-conflict-dialog-open')).toBe(false);
  });
});
