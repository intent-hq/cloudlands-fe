/**
 * @vitest-environment jsdom
 *
 * When every usable runner is `onRequest` under `strategy: "order"` (no
 * `START_ON_BACKEND` option), `startOnDefault` leaves the choice unset (`''`).
 * `StartOnPicker` must show an unselected "Choose a runner" state with no
 * checked option rather than falsely highlighting the host or first runner,
 * while still allowing explicit selection of any runner (including the host).
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  START_ON_BACKEND,
  START_ON_HOST,
  type StartOnOption,
} from '$features/remote-machines/start-on';
import StartOnPicker from './StartOnPicker.svelte';

const HOST_ON_REQUEST: StartOnOption = {
  id: START_ON_HOST,
  label: 'Build box',
  platform: null,
  disabled: false,
  role: 'onRequest',
};
const RUNNER_ON_REQUEST: StartOnOption = {
  id: 'd-pc',
  label: 'Gaming PC',
  platform: null,
  disabled: false,
  role: 'onRequest',
};
const RUNNER_UNAVAILABLE_AUTO: StartOnOption = {
  id: 'd-offline',
  label: 'Offline Mac',
  platform: null,
  disabled: true,
  reason: 'Unreachable',
  role: 'auto',
};
const AUTO_OPTION: StartOnOption = {
  id: START_ON_BACKEND,
  label: 'Auto',
  platform: null,
  disabled: false,
};

afterEach(cleanup);

describe('StartOnPicker when every usable runner is onRequest', () => {
  it('shows "Choose a runner" with nothing checked and lets the user pick the host explicitly', async () => {
    const onChange = vi.fn();
    render(StartOnPicker, {
      props: {
        value: START_ON_BACKEND,
        options: [HOST_ON_REQUEST, RUNNER_ON_REQUEST],
        onChange,
        open: true,
      },
    });
    const trigger = screen.getByTestId('start-on-picker').querySelector('button')!;
    expect(trigger.textContent).toContain('Choose a runner');
    expect(trigger.textContent).not.toContain('Build box');
    expect(trigger.textContent).not.toContain('Gaming PC');

    const selectedOptions = screen
      .getAllByRole('option')
      .filter((el) => el.getAttribute('aria-selected') === 'true');
    expect(selectedOptions).toEqual([]);

    const hostOption = screen.getByRole('option', { name: /Build box/ });
    await fireEvent.pointerUp(hostOption, { pointerType: 'mouse', button: 0 });
    expect(onChange).toHaveBeenCalledWith(START_ON_HOST);
  });

  it('shows "Choose a runner" when the only auto runner is unavailable and usable runners are onRequest', () => {
    render(StartOnPicker, {
      props: {
        value: START_ON_BACKEND,
        options: [RUNNER_UNAVAILABLE_AUTO, HOST_ON_REQUEST],
        onChange: () => {},
      },
    });
    const trigger = screen.getByTestId('start-on-picker').querySelector('button')!;
    expect(trigger.textContent).toContain('Choose a runner');
    expect(trigger.textContent).not.toContain('Build box');
    expect(trigger.textContent).not.toContain('Offline Mac');
  });

  it('shows "Choose a runner" on an orchestrator with no host row when all runners are onRequest', () => {
    render(StartOnPicker, {
      props: {
        value: START_ON_BACKEND,
        options: [RUNNER_ON_REQUEST],
        onChange: () => {},
      },
    });
    const trigger = screen.getByTestId('start-on-picker').querySelector('button')!;
    expect(trigger.textContent).toContain('Choose a runner');
    expect(trigger.textContent).not.toContain('Gaming PC');
  });

  it('still shows the host row when lockedReason locks the form to the host', () => {
    render(StartOnPicker, {
      props: {
        value: START_ON_BACKEND,
        options: [RUNNER_ON_REQUEST, HOST_ON_REQUEST],
        onChange: () => {},
        lockedReason: 'A new repository starts on Build box.',
      },
    });
    const row = screen.getByTestId('start-on-picker');
    expect(row.textContent).toContain('Build box');
    expect(row.textContent).not.toContain('Choose a runner');
  });

  it('shows Auto when options include START_ON_BACKEND (leastBusy strategy)', () => {
    render(StartOnPicker, {
      props: {
        value: START_ON_BACKEND,
        options: [AUTO_OPTION, HOST_ON_REQUEST, RUNNER_ON_REQUEST],
        onChange: () => {},
      },
    });
    const trigger = screen.getByTestId('start-on-picker').querySelector('button')!;
    expect(trigger.textContent).toContain('Auto');
    expect(trigger.textContent).not.toContain('Choose a runner');
  });

  it('shows the chosen onRequest runner once picked explicitly', () => {
    render(StartOnPicker, {
      props: {
        value: START_ON_HOST,
        options: [HOST_ON_REQUEST, RUNNER_ON_REQUEST],
        onChange: () => {},
      },
    });
    const trigger = screen.getByTestId('start-on-picker').querySelector('button')!;
    expect(trigger.textContent).toContain('Build box');
    expect(trigger.textContent).not.toContain('Choose a runner');
  });
});
