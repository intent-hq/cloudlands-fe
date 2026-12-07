/**
 * ConnectBackendModal Component Tests
 *
 * Covers the two-step add flow: enter host/port/token → capture fingerprint →
 * confirm → store + open. The saga-owned request actions are mocked so the
 * flow is observable without real IPC.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte';
import { warmImport } from '../../../test/warm-import';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  start: async () => {},
  stop: async () => {},
  captureFingerprintRequested: vi.fn(),
  addConnectionRequested: vi.fn(),
  openConnectionRequested: vi.fn(),
  loadKeychainSyncStateRequested: vi.fn(),
  setKeychainSyncEnabledRequested: vi.fn(),
  openExternalUrl: vi.fn(),
  // The keychain sync state the mocked selector serves; tests set it before
  // render. Null = not loaded (checkbox hidden, adds proceed normally).
  syncState: {
    value: null as { supported: boolean; enabled: boolean; status: null } | null,
  },
  // The page host (intent-web) the mocked slice reports; null = desktop app.
  browserHost: {
    value: null as {
      manageConnections: boolean;
      backendBound: boolean;
      tailcatAvailable: boolean;
    } | null,
  },
}));

vi.mock('svelte-fa', () => ({
  default: () => null,
}));

vi.mock('$store/renderer/store', async () => {
  const { createConnectionsHarness } =
    await import('$store/renderer/slices/connections/connections.test-helpers');
  const harness = createConnectionsHarness(
    () => ({ keychainSync: mocks.syncState.value, browserHost: mocks.browserHost.value }),
    mocks.dispatch,
  );
  mocks.start = harness.start;
  mocks.stop = harness.stop;
  return { store: harness.store };
});

vi.mock('$lib/utils/open-external', () => ({
  openExternalUrl: mocks.openExternalUrl,
}));

warmImport(() => import('./ConnectBackendModal.svelte'));

async function fillDetails() {
  await fireEvent.input(screen.getByLabelText('Machine name'), {
    target: { value: 'Studio Mac' },
  });
  await fireEvent.input(screen.getByLabelText('Host'), { target: { value: '10.0.0.2' } });
  await fireEvent.input(screen.getByLabelText('Port'), { target: { value: '4180' } });
  await fireEvent.input(screen.getByLabelText('Access token'), {
    target: { value: 'secret-token' },
  });
}

describe('ConnectBackendModal', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.syncState.value = null;
    mocks.browserHost.value = null;
    mocks.captureFingerprintRequested.mockImplementation((params) => ({
      payload: [params],
      promise: Promise.resolve({ fingerprint: 'AA:BB:CC:DD', tokenValid: true }),
    }));
    mocks.loadKeychainSyncStateRequested.mockImplementation(() => ({
      payload: [],
      promise: Promise.resolve(mocks.syncState.value),
    }));
    mocks.setKeychainSyncEnabledRequested.mockImplementation((enabled) => ({
      payload: [enabled],
      promise: Promise.resolve({ supported: true, enabled, status: null }),
    }));
    mocks.addConnectionRequested.mockImplementation((params) => ({
      payload: [params],
      promise: Promise.resolve({
        connection: {
          id: 'r1',
          label: '10.0.0.2:4180',
          host: '10.0.0.2',
          port: 4180,
          fingerprint: 'AA:BB:CC:DD',
          isLocal: false,
        },
        switched: false,
      }),
    }));
    mocks.openConnectionRequested.mockImplementation((id) => ({
      payload: [id],
      promise: Promise.resolve({ status: 'opened', id }),
    }));
    window.electronAPI = {
      ...window.electronAPI,
      on: vi.fn(() => 'listener'),
      offById: vi.fn(),
      invoke: vi.fn((channel: string, params?: any) => {
        if (channel === 'connections:list')
          return Promise.resolve({ connections: [], activeId: 'local', windowBackendId: 'local' });
        if (channel === 'connections:capture-fingerprint')
          return mocks.captureFingerprintRequested(params).promise;
        if (channel === 'connections:add') return mocks.addConnectionRequested(params).promise;
        if (channel === 'connections:open') return mocks.openConnectionRequested(params.id).promise;
        if (channel === 'connections:sync-get-state')
          return mocks.loadKeychainSyncStateRequested().promise;
        if (channel === 'connections:sync-set-enabled')
          return mocks.setKeychainSyncEnabledRequested(params.enabled).promise;
        throw new Error(`Unexpected channel ${channel}`);
      }),
    } as Window['electronAPI'];
    await mocks.start();
  });
  afterEach(() => mocks.stop());

  it('captures the fingerprint on Continue and shows the confirm step', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    const status = screen.getByRole('status');
    const detailsStatus = status.textContent;
    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(mocks.captureFingerprintRequested).toHaveBeenCalledWith({
      host: '10.0.0.2',
      port: 4180,
      token: 'secret-token',
    });

    // Confirm step: the captured fingerprint is shown for the user to verify.
    expect(await screen.findByText('AA:BB:CC:DD')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Confirm & connect' })).toBeTruthy();
    expect(screen.getByRole('status')).toBe(status);
    expect(status.textContent).not.toBe(detailsStatus);
  });

  it('shows both daemon versions and update guidance when compatibility inspection rejects', async () => {
    const { m } = await import('../../../shared/paraglide/messages.js');
    const warning = m.modals_connect_identityMethodUnavailable_error({
      method: 'principal.me',
      backendVersion: '0.9.12',
      bundledVersion: '0.9.137',
    });
    mocks.addConnectionRequested.mockImplementation((params) => ({
      payload: [params],
      promise: Promise.reject(new Error(warning)),
    }));
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });
    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));
    const message = await screen.findByText(warning);
    expect(message.textContent).toContain('0.9.12');
    expect(message.textContent).toContain('0.9.137');
    expect(message.textContent).toContain('Update and restart');
    expect(message.textContent).not.toContain('secret-token');
    expect(mocks.openConnectionRequested).not.toHaveBeenCalled();
  });

  it('stores and opens the connection on confirm', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

    expect(mocks.addConnectionRequested).toHaveBeenCalledWith({
      label: 'Studio Mac',
      accent: 'blue',
      deviceIcon: 'auto',
      host: '10.0.0.2',
      port: 4180,
      fingerprint: 'AA:BB:CC:DD',
      token: 'secret-token',
      detectHosts: true,
      refuseNode: 'backend-unsupported',
    });
    await vi.waitFor(() => expect(mocks.openConnectionRequested).toHaveBeenCalledWith('r1'));
  });

  it('passes detectHosts: false when the detect-all-IPs switch is turned off', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    await fillDetails();
    const toggle = screen.getByRole('switch', { name: 'Detect all backend IPs' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

    expect(mocks.addConnectionRequested).toHaveBeenCalledWith({
      label: 'Studio Mac',
      accent: 'blue',
      deviceIcon: 'auto',
      host: '10.0.0.2',
      port: 4180,
      fingerprint: 'AA:BB:CC:DD',
      token: 'secret-token',
      detectHosts: false,
      refuseNode: 'backend-unsupported',
    });
  });

  it('disables switches during capture and preserves choices after returning to details', async () => {
    mocks.syncState.value = { supported: true, enabled: true, status: null };
    let finishCapture!: (value: { fingerprint: string; tokenValid: boolean }) => void;
    mocks.captureFingerprintRequested.mockImplementationOnce((params) => ({
      payload: [params],
      promise: new Promise((resolve) => {
        finishCapture = resolve;
      }),
    }));
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });
    await fillDetails();
    const detection = screen.getByRole('switch', {
      name: 'Detect all backend IPs',
    }) as HTMLButtonElement;
    const cloud = screen.getByRole('switch', { name: 'Save to iCloud' }) as HTMLButtonElement;
    await fireEvent.click(detection);
    await fireEvent.click(cloud);
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(detection.disabled).toBe(true);
    expect(cloud.disabled).toBe(true);
    expect(screen.getByRole('status').closest('[aria-busy]')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    finishCapture({ fingerprint: 'AA:BB:CC:DD', tokenValid: true });
    await screen.findByText('AA:BB:CC:DD');
    expect(screen.getByRole('status').closest('[aria-busy]')?.getAttribute('aria-busy')).toBe(
      'false',
    );
    await fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    for (const label of ['Detect all backend IPs', 'Save to iCloud']) {
      const toggle = screen.getByRole('switch', { name: label }) as HTMLButtonElement;
      expect(toggle.disabled).toBe(false);
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      const description = document.getElementById(toggle.getAttribute('aria-describedby')!);
      expect(description?.textContent?.trim()).toBeTruthy();
    }
    expect(mocks.addConnectionRequested).not.toHaveBeenCalled();
  });

  it('requires a name and assigns the selected accent', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true, defaultAccent: 'teal' } });

    await fireEvent.input(screen.getByLabelText('Host'), { target: { value: '10.0.0.2' } });
    await fireEvent.input(screen.getByLabelText('Access token'), { target: { value: 'token' } });
    expect((screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    await fireEvent.input(screen.getByLabelText('Machine name'), {
      target: { value: 'Render box' },
    });
    expect(screen.queryByRole('button', { name: 'Use Rose accent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Use Orange accent' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Use Emerald accent' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

    expect(mocks.addConnectionRequested).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Render box', accent: 'emerald' }),
    );
  });

  it('can explicitly add a connection without an accent', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Use None accent' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

    expect(mocks.addConnectionRequested).toHaveBeenCalledWith(
      expect.objectContaining({ accent: null }),
    );
  });

  it('offers Automatic first and stores an explicit device icon override', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    const picker = screen.getByTestId('device-icon-picker-trigger');
    expect(picker.getAttribute('aria-label')).toContain('Automatic (Desktop)');
    picker.focus();
    await fireEvent.keyDown(picker, { key: 'Enter' });
    await fireEvent.keyDown(picker, { key: 'End' });
    await fireEvent.keyDown(picker, { key: 'Enter' });
    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

    expect(mocks.addConnectionRequested).toHaveBeenCalledWith(
      expect.objectContaining({ deviceIcon: 'pottedPlant' }),
    );
  });

  it('dismisses the icon picker before dismissing the modal with Escape', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    const picker = screen.getByRole('combobox');
    picker.focus();
    await fireEvent.keyDown(picker, { key: 'Enter' });
    expect(picker.getAttribute('aria-expanded')).toBe('true');
    await fireEvent.keyDown(picker, { key: 'Escape' });
    await vi.waitFor(() => expect(picker.getAttribute('aria-expanded')).toBe('false'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(picker);
    // Leave the focus-triggered tooltip before asserting dialog dismissal.
    const name = screen.getByLabelText('Machine name');
    name.focus();
    await fireEvent.focus(name);
    await fireEvent.keyDown(name, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.captureFingerprintRequested).not.toHaveBeenCalled();
    expect(mocks.addConnectionRequested).not.toHaveBeenCalled();
  });

  it('preserves a pointer-selected icon after returning to details and stores its value', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    const picker = screen.getByRole('combobox');
    picker.focus();
    await fireEvent.keyDown(picker, { key: 'Enter' });
    await fireEvent.pointerUp(screen.getByRole('option', { name: 'Laptop', exact: true }), {
      pointerType: 'mouse',
    });
    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('combobox').getAttribute('aria-label')).toContain('Laptop');
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

    expect(mocks.addConnectionRequested).toHaveBeenCalledWith(
      expect.objectContaining({ deviceIcon: 'laptop' }),
    );
  });

  it('opens the backend after main re-pairs an active connection', async () => {
    mocks.addConnectionRequested.mockImplementationOnce((params) => ({
      payload: [params],
      promise: Promise.resolve({
        connection: {
          id: 'r1',
          label: '10.0.0.2:4180',
          host: '10.0.0.2',
          port: 4180,
          fingerprint: 'AA:BB:CC:DD',
          isLocal: false,
        },
        switched: true,
      }),
    }));

    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

    await vi.waitFor(() => expect(mocks.addConnectionRequested).toHaveBeenCalled());
    // Opening is non-destructive even though main already refreshed the client.
    await vi.waitFor(() => expect(screen.queryByLabelText('Host')).toBeNull());
    expect(mocks.openConnectionRequested).toHaveBeenCalledWith('r1');
  });

  it('surfaces a capture error inline and stays on the details step', async () => {
    mocks.captureFingerprintRequested.mockImplementationOnce((params) => ({
      payload: [params],
      promise: Promise.reject(new Error('unreachable host')),
    }));

    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect((await screen.findByRole('alert')).textContent).toBe('unreachable host');
    expect(mocks.addConnectionRequested).not.toHaveBeenCalled();
    // Still on details: the Host field is present.
    expect(screen.getByLabelText('Host')).toBeTruthy();
  });

  it('surfaces a 401 token rejection inline and blocks the confirm step', async () => {
    mocks.captureFingerprintRequested.mockImplementationOnce((params) => ({
      payload: [params],
      promise: Promise.resolve({ fingerprint: 'AA:BB:CC:DD', tokenValid: false, statusCode: 401 }),
    }));

    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText(/rejected this access token/i)).toBeTruthy();
    expect(mocks.addConnectionRequested).not.toHaveBeenCalled();
    // Still on details: the Host field is present, no confirm button.
    expect(screen.getByLabelText('Host')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm & connect' })).toBeNull();
  });

  it('stays open with an inline error when the post-add open resolves secret-unavailable (#3783)', async () => {
    mocks.openConnectionRequested.mockImplementationOnce((id) => ({
      payload: [id],
      promise: Promise.resolve({ status: 'secret-unavailable' }),
    }));

    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByText('AA:BB:CC:DD');
    await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

    await vi.waitFor(() => expect(mocks.openConnectionRequested).toHaveBeenCalledWith('r1'));
    // A resolved secret-unavailable is a failure: the modal must not close as
    // if the open succeeded, and the confirm action is re-enabled.
    expect(await screen.findByText(/access token could not be read back/i)).toBeTruthy();
    const confirm = screen.getByRole('button', { name: 'Confirm & connect' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
  });

  it('surfaces a 403 rejection (WS API disabled) with its dedicated message', async () => {
    mocks.captureFingerprintRequested.mockImplementationOnce((params) => ({
      payload: [params],
      promise: Promise.resolve({ fingerprint: 'AA:BB:CC:DD', tokenValid: false, statusCode: 403 }),
    }));

    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    await fillDetails();
    await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByText(/WebSocket API is disabled/i)).toBeTruthy();
    expect(mocks.addConnectionRequested).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Host')).toBeTruthy();
  });

  it('applies the re-pair prefill on open but lets the user clear the field afterwards', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, {
      props: { open: true, prefillHost: '10.0.0.9', prefillPort: 4443 },
    });

    const hostInput = screen.getByLabelText('Host') as HTMLInputElement;
    const portInput = screen.getByLabelText('Port') as HTMLInputElement;
    expect(hostInput.value).toBe('10.0.0.9');
    expect(portInput.value).toBe('4443');

    // Clearing the field must stick — the prefill only applies on the
    // closed→open transition, not on every keystroke.
    await fireEvent.input(hostInput, { target: { value: '' } });
    expect(hostInput.value).toBe('');
  });

  it('shows the headless-install hint and opens the intentd repo via the external opener', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    // The hint renders on the details step, under the where-to-find help.
    expect(screen.getByText(/run a headless intentd/i)).toBeTruthy();

    const link = screen.getByRole('link', { name: 'github.com/intent-hq/intentd' });
    await fireEvent.click(link);

    expect(mocks.openExternalUrl).toHaveBeenCalledWith('https://github.com/intent-hq/intentd');
  });

  it('keeps Continue disabled until name, host, a valid port, and token are provided', async () => {
    const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
    render(ConnectBackendModal, { props: { open: true } });

    const continueBtn = () => screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(continueBtn().disabled).toBe(true);

    await fireEvent.input(screen.getByLabelText('Machine name'), {
      target: { value: 'Studio Mac' },
    });
    await fireEvent.input(screen.getByLabelText('Host'), { target: { value: '10.0.0.2' } });
    await fireEvent.input(screen.getByLabelText('Port'), { target: { value: 'not-a-port' } });
    await fireEvent.input(screen.getByLabelText('Access token'), { target: { value: 't' } });
    expect(continueBtn().disabled).toBe(true);

    await fireEvent.input(screen.getByLabelText('Port'), { target: { value: '4180' } });
    expect(continueBtn().disabled).toBe(false);
  });

  describe('Save to iCloud', () => {
    const macSync = (enabled: boolean) => ({ supported: true, enabled, status: null });

    async function renderAndReachConfirm() {
      const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
      render(ConnectBackendModal, { props: { open: true } });
      await fillDetails();
      await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByText('AA:BB:CC:DD');
    }

    it('hides the switch entirely when sync is unsupported (non-macOS)', async () => {
      mocks.syncState.value = { supported: false, enabled: false, status: null };
      const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
      render(ConnectBackendModal, { props: { open: true } });

      expect(screen.queryByRole('switch', { name: 'Save to iCloud' })).toBeNull();
    });

    it('keeps iCloud enabled by default on macOS and adds without syncExcluded', async () => {
      mocks.syncState.value = macSync(true);
      await renderAndReachConfirm();

      await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

      expect(mocks.addConnectionRequested).toHaveBeenCalledWith(
        expect.not.objectContaining({ syncExcluded: true }),
      );
      await vi.waitFor(() => expect(mocks.openConnectionRequested).toHaveBeenCalledWith('r1'));
    });

    it('adds with syncExcluded: true when sync is on but the switch is off', async () => {
      mocks.syncState.value = macSync(true);
      const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
      render(ConnectBackendModal, { props: { open: true } });

      const toggle = screen.getByRole('switch', { name: 'Save to iCloud' });
      expect(toggle.getAttribute('aria-checked')).toBe('true');
      await fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-checked')).toBe('false');

      await fillDetails();
      await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByText('AA:BB:CC:DD');
      await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

      expect(mocks.addConnectionRequested).toHaveBeenCalledWith({
        label: 'Studio Mac',
        accent: 'blue',
        deviceIcon: 'auto',
        host: '10.0.0.2',
        port: 4180,
        fingerprint: 'AA:BB:CC:DD',
        token: 'secret-token',
        detectHosts: true,
        syncExcluded: true,
        refuseNode: 'backend-unsupported',
      });
      expect(mocks.setKeychainSyncEnabledRequested).not.toHaveBeenCalled();
    });

    it('shows the enable-sync confirm when sync is off; confirming adds then enables sync', async () => {
      mocks.syncState.value = macSync(false);
      await renderAndReachConfirm();

      await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

      // The machine-global consequences are stated before anything happens.
      expect(await screen.findByText(/syncs all backends on this Mac/i)).toBeTruthy();
      expect(mocks.addConnectionRequested).not.toHaveBeenCalled();

      await fireEvent.click(screen.getByRole('button', { name: 'Enable sync & add' }));

      expect(mocks.addConnectionRequested).toHaveBeenCalledWith(
        expect.not.objectContaining({ syncExcluded: true }),
      );
      await vi.waitFor(() =>
        expect(mocks.setKeychainSyncEnabledRequested).toHaveBeenCalledWith(true),
      );
      await vi.waitFor(() => expect(mocks.openConnectionRequested).toHaveBeenCalledWith('r1'));
    });

    it('declining the enable-sync confirm still adds the backend, excluded from sync', async () => {
      mocks.syncState.value = macSync(false);
      await renderAndReachConfirm();

      await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));
      await screen.findByText(/syncs all backends on this Mac/i);
      await fireEvent.click(screen.getByRole('button', { name: 'Add without iCloud' }));

      await vi.waitFor(() =>
        expect(mocks.addConnectionRequested).toHaveBeenCalledWith(
          expect.objectContaining({ syncExcluded: true }),
        ),
      );
      expect(mocks.setKeychainSyncEnabledRequested).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(mocks.openConnectionRequested).toHaveBeenCalledWith('r1'));
    });

    it('adds with syncExcluded and no confirm dialog when sync and the switch are off', async () => {
      mocks.syncState.value = macSync(false);
      const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
      render(ConnectBackendModal, { props: { open: true } });

      await fireEvent.click(screen.getByRole('switch', { name: 'Save to iCloud' }));
      await fillDetails();
      await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByText('AA:BB:CC:DD');
      await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));

      expect(screen.queryByText(/syncs all backends on this Mac/i)).toBeNull();
      expect(mocks.addConnectionRequested).toHaveBeenCalledWith(
        expect.objectContaining({ syncExcluded: true }),
      );
      expect(mocks.setKeychainSyncEnabledRequested).not.toHaveBeenCalled();
    });

    it('a failed add on the enable-sync path leaves machine-global sync untouched', async () => {
      mocks.syncState.value = macSync(false);
      mocks.addConnectionRequested.mockImplementationOnce((params) => ({
        payload: [params],
        promise: Promise.reject(new Error('token rejected')),
      }));
      await renderAndReachConfirm();

      await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));
      await screen.findByText(/syncs all backends on this Mac/i);
      await fireEvent.click(screen.getByRole('button', { name: 'Enable sync & add' }));

      // The bundled action did not complete: no machine-global side effect.
      expect(await screen.findByText('token rejected')).toBeTruthy();
      expect(mocks.setKeychainSyncEnabledRequested).not.toHaveBeenCalled();
      expect(mocks.openConnectionRequested).not.toHaveBeenCalled();
    });

    it('surfaces an enable-sync failure inline after a successful add (no open)', async () => {
      mocks.syncState.value = macSync(false);
      mocks.setKeychainSyncEnabledRequested.mockImplementationOnce((enabled) => ({
        payload: [enabled],
        promise: Promise.reject(new Error('keychain unavailable')),
      }));
      await renderAndReachConfirm();

      await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));
      await screen.findByText(/syncs all backends on this Mac/i);
      await fireEvent.click(screen.getByRole('button', { name: 'Enable sync & add' }));

      expect(await screen.findByText('keychain unavailable')).toBeTruthy();
      // The add ran first (sync enable only after a successful add).
      expect(mocks.addConnectionRequested).toHaveBeenCalled();
      expect(mocks.openConnectionRequested).not.toHaveBeenCalled();
    });

    it('the enable-sync step has a Back button returning to details with values kept', async () => {
      mocks.syncState.value = macSync(false);
      await renderAndReachConfirm();

      await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));
      await screen.findByText(/syncs all backends on this Mac/i);
      await fireEvent.click(screen.getByRole('button', { name: 'Back' }));

      // Back on the details step, entered values intact, nothing dispatched.
      expect((screen.getByLabelText('Host') as HTMLInputElement).value).toBe('10.0.0.2');
      expect((screen.getByLabelText('Access token') as HTMLInputElement).value).toBe(
        'secret-token',
      );
      expect(mocks.addConnectionRequested).not.toHaveBeenCalled();
      expect(mocks.setKeychainSyncEnabledRequested).not.toHaveBeenCalled();
    });

    it('falls back to the preload platform gate while the sync state has not loaded', async () => {
      // Sync state never loads (null) but the preload bridge says darwin: the
      // consent checkbox must still render so a fast add cannot silently
      // default to synced without the user ever seeing the opt-out.
      mocks.syncState.value = null;
      (window as any).electronAPI = { ...(window as any).electronAPI, platform: 'darwin' };
      try {
        const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
        render(ConnectBackendModal, { props: { open: true } });

        expect(screen.getByRole('switch', { name: 'Save to iCloud' })).toBeTruthy();
      } finally {
        delete (window as any).electronAPI.platform;
      }
    });

    it('never offers iCloud in a browser served by intent-web, even on a Mac', async () => {
      // The web shim reports the client's platform (darwin on a Mac) and the
      // keychain state never loads there, but intent-web stores machines on
      // the server: there is no keychain to sync to.
      mocks.browserHost.value = {
        manageConnections: true,
        backendBound: true,
        tailcatAvailable: false,
      };
      (window as any).electronAPI = { ...(window as any).electronAPI, platform: 'darwin' };
      try {
        const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
        render(ConnectBackendModal, { props: { open: true } });
        await fillDetails();
        expect(screen.queryByRole('switch', { name: 'Save to iCloud' })).toBeNull();
        await fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
        await screen.findByText('AA:BB:CC:DD');
        await fireEvent.click(screen.getByRole('button', { name: 'Confirm & connect' }));
        await waitFor(() => expect(mocks.addConnectionRequested).toHaveBeenCalled());
        expect(screen.queryByRole('button', { name: 'Add without iCloud' })).toBeNull();
        expect(mocks.setKeychainSyncEnabledRequested).not.toHaveBeenCalled();
        expect(mocks.addConnectionRequested.mock.calls[0][0]).not.toHaveProperty(
          'syncExcluded',
          true,
        );
      } finally {
        delete (window as any).electronAPI.platform;
      }
    });

    it('refreshes the keychain sync state when the modal opens', async () => {
      const ConnectBackendModal = (await import('./ConnectBackendModal.svelte')).default;
      render(ConnectBackendModal, { props: { open: true } });

      await vi.waitFor(() => expect(mocks.loadKeychainSyncStateRequested).toHaveBeenCalled());
    });
  });
});
