import { m } from '$shared/paraglide/messages.js';
import { fireEvent, render } from '@testing-library/svelte';
import { expect, it, vi } from 'vitest';
import WebBenchSettings from './WebBenchSettings.svelte';

const { inspect, commit } = vi.hoisted(() => ({ inspect: vi.fn(), commit: vi.fn() }));
vi.mock('$features/desktop-views/web-install.svelte', () => ({
  webInstaller: () => ({
    inspect,
    commit,
    busy: false,
    get failed() {
      return commit.mock.results.at(-1)?.value === false;
    },
    views: [{ id: 'team', name: 'Team', version: '1.0.0', imported: true }],
  }),
}));

it('provides an empty picker for retrying the same Bench ZIP', async () => {
  const { container } = render(WebBenchSettings, { onChange: vi.fn() });
  const picker = () => container.querySelector<HTMLInputElement>('#web-view-zip')!;
  const file = new File(['zip'], 'intent-view.zip');
  const first = picker();
  await fireEvent.change(first, { target: { files: [file] } });
  expect(picker()).not.toBe(first);
  expect(picker().files).toHaveLength(0);
  await fireEvent.change(picker(), { target: { files: [file] } });
  expect(inspect).toHaveBeenCalledTimes(2);
});

it('previews the linked repository without installing it', async () => {
  inspect.mockClear();
  const repository = 'https://github.com/acme/research';
  const onChange = vi.fn();
  const { container } = render(WebBenchSettings, { onChange, repository });
  expect(inspect).toHaveBeenCalledExactlyOnceWith(repository);
  expect(container.querySelector<HTMLInputElement>('input[type="url"]')?.value).toBe(repository);
  expect(onChange).not.toHaveBeenCalled();
});

it.each([true, false])(
  'offers reload in a fresh tab only after successful removal (success=%s)',
  async (success) => {
    commit.mockReset().mockReturnValue(success);
    const ui = render(WebBenchSettings, { onChange: vi.fn() });
    expect(ui.queryByText(m.settings_views_reloadRemoved())).toBeNull();
    await fireEvent.click(ui.getByText(m.settings_views_remove()));
    expect(commit).toHaveBeenCalledWith(true, 'team');
    expect(Boolean(ui.queryByText(m.settings_views_reloadRemoved()))).toBe(success);
  },
);
