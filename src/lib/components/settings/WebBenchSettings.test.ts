import { fireEvent, render } from '@testing-library/svelte';
import { expect, it, vi } from 'vitest';
import WebBenchSettings from './WebBenchSettings.svelte';

const inspect = vi.hoisted(() => vi.fn());
vi.mock('$features/desktop-views/web-install.svelte', () => ({
  webInstaller: () => ({ inspect, busy: false }),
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
