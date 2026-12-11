import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConnectConfig } from 'ssh2';
import type { SshSetupEvent, SshSetupLink, SshSetupStartParams } from '$shared/types/machine-setup';
import {
  createSshSetupRunner,
  installCommand,
  environmentWords,
  parseExecStart,
  parseExistingInstall,
  settingEnabled,
  SSH_SETUP_TIMEOUTS,
  sshErrorCode,
  type SshChannelLike,
  type SshClientError,
  type SshClientLike,
  type SshSetupRunnerDeps,
} from '../ssh-setup-runner';
import { sha256Fingerprint } from '../known-hosts';
import {
  chunked,
  installerOutput,
  NODE_SECRET,
  NODE_URI,
  PAIR_NODE_OUTPUT,
  PAIR_OUTPUT,
  PAIR_TOKEN,
  PAIR_URI,
  TEST_HOST_KEYS,
} from './fixtures';

const PASSWORD = 'hunter2-PASSWORD-xyz';
const PASSPHRASE = 'correct-horse-PASSPHRASE';

const HOST_KEY = TEST_HOST_KEYS.ed25519;
const OTHER_KEY = TEST_HOST_KEYS.otherEd25519;
const KNOWN = `box ssh-ed25519 ${HOST_KEY.toString('base64')}\n`;

/** What the fake server answers for one exec. `hang` never closes. */
type Reply = { stdout?: string; stderr?: string; code?: number | null; chunk?: number } | 'hang';

interface FakeOptions {
  /** Fail the connection with this error instead of signing in. */
  connectError?: SshClientError;
  hostKey?: Buffer;
  exec(command: string): Reply;
}

class FakeChannel extends EventEmitter {
  stderr = new EventEmitter();
  signals: string[] = [];
  signal(name: string) {
    this.signals.push(name);
  }
}

/** The command inside `sh -c '…'`; anything else is returned as sent. */
function unwrapShell(command: string): string {
  const match = /^sh -c '([\s\S]*)'$/.exec(command);
  return match ? match[1].replaceAll("'\\''", "'") : command;
}

class FakeClient extends EventEmitter {
  config: ConnectConfig | null = null;
  ended = false;
  /** Commands as the remote sh runs them. */
  commands: string[] = [];
  /** Commands exactly as sent to the login shell. */
  sent: string[] = [];
  channels: FakeChannel[] = [];

  constructor(private readonly options: FakeOptions) {
    super();
  }

  connect(config: ConnectConfig) {
    this.config = config;
    queueMicrotask(() => {
      if (this.ended) return;
      if (this.options.connectError) {
        this.emit('error', this.options.connectError);
        return;
      }
      const verifier = config.hostVerifier as (key: Buffer, verify: (ok: boolean) => void) => void;
      verifier(this.options.hostKey ?? HOST_KEY, (ok) => {
        if (this.ended) return;
        if (!ok) {
          const error: SshClientError = new Error('Host denied (verification failed)');
          error.level = 'client-ssh';
          this.emit('error', error);
          this.emit('close');
          return;
        }
        this.emit('ready');
      });
    });
    return this;
  }

  exec(
    command: string,
    _options: unknown,
    callback: (error: Error | undefined, channel: SshChannelLike) => void,
  ) {
    this.sent.push(command);
    const inner = unwrapShell(command);
    this.commands.push(inner);
    const channel = new FakeChannel();
    this.channels.push(channel);
    const reply = this.options.exec(inner);
    callback(undefined, channel);
    if (reply === 'hang') return this;
    queueMicrotask(() => {
      if (this.ended) return;
      for (const chunk of chunked(reply.stdout ?? '', reply.chunk ?? 7))
        channel.emit('data', chunk);
      for (const chunk of chunked(reply.stderr ?? '', 5)) channel.stderr.emit('data', chunk);
      channel.emit('close', reply.code === undefined ? 0 : reply.code);
    });
    return this;
  }

  end() {
    this.ended = true;
    return this;
  }
}

/** A computer that already runs intentd. */
interface Existing {
  /** Path the binary lookup finds. */
  binary: string;
  /** The installer's user unit, if any. */
  /** The unit as systemd shows it (`show`), or as the installer's file has it. */
  unit?: { exec?: string; dataDir?: string; shown?: boolean };
  /** An intentd process runs that `status` can't reach. */
  elsewhere?: boolean;
  running?: boolean;
  /** systemd reports the unit active (while the daemon is still starting). */
  active?: boolean;
  /** `intentd status` answers once started. */
  comesUp?: boolean;
  start?: Reply;
  pair?: Reply;
  /** `settings server.wsApi.enabled` / `server.tunnel.enabled` before and after pairing. */
  settings?: [boolean, boolean];
  settingsAfter?: [boolean, boolean];
}

interface Script {
  existing?: Existing;
  os?: string;
  install?: Reply;
  pair?: Reply;
  linger?: string[];
  sudoEnables?: boolean;
}

function server(script: Script = {}): (command: string) => Reply {
  const lingerStates = [...(script.linger ?? ['Linger=yes'])];
  let enabled = false;
  let settingsCalls = 0;
  return (command) => {
    if (command.startsWith('uname -s'))
      return { stdout: `${script.os ?? 'Linux'}\nbuild-box\ndev\n` };
    const existing = script.existing;
    if (command.includes('intentd.service')) {
      const unit = existing?.unit;
      if (!unit) return { stdout: '' };
      const quotedDir = unit.dataDir
        ? `"INTENTD_DATA_DIR=${unit.dataDir.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
        : '';
      return {
        stdout: [
          'unit=1',
          ...(unit.exec
            ? [
                unit.shown
                  ? `execshow={ path=${unit.exec} ; argv[]=${unit.exec} serve ; ignore_errors=no }`
                  : `exec=${unit.exec}`,
              ]
            : []),
          ...(unit.dataDir ? [`env=OTHER=1 ${quotedDir}`] : []),
        ].join('\n'),
      };
    }
    if (command.startsWith('for p in'))
      return existing ? { stdout: `${existing.binary}\n` } : { code: 1 };
    if (existing) {
      if (command.startsWith('i=0; while')) return { code: existing.comesUp === false ? 1 : 0 };
      if (command.startsWith('pgrep')) return { stdout: existing.elsewhere ? '4242\n' : '' };
      if (command.includes('is-active'))
        return { stdout: existing.active ? 'active\n' : 'inactive\n' };
      if (command.includes('systemctl --user start')) return { code: 0 };
      if (command.endsWith(' status')) return { code: existing.running ? 0 : 1 };
      if (command.endsWith(' start')) return existing.start ?? { code: 0 };
      if (command.includes('settings server.wsApi.enabled')) {
        const values =
          settingsCalls++ === 0 ? existing.settings : (existing.settingsAfter ?? existing.settings);
        const [ws, tunnel] = values ?? [true, true];
        // The real output: `<key> = <value>`, then indented details.
        const block = (key: string, value: boolean) =>
          `${key} = ${value}\n  type: boolean\n  default: false\n  origin: file\n  A description.\n`;
        return {
          stdout: block('server.wsApi.enabled', ws) + block('server.tunnel.enabled', tunnel),
        };
      }
      if (command.includes(' pair ')) return existing.pair ?? { stdout: PAIR_OUTPUT };
    }
    if (command.includes('install.sh'))
      return script.install ?? { stdout: installerOutput(PAIR_URI) };
    if (command.includes('command -v intentd')) return script.pair ?? { stdout: PAIR_OUTPUT };
    if (command.includes('enable-linger')) {
      enabled = script.sudoEnables === true;
      return { code: enabled ? 0 : 1, stderr: 'sudo: a password is required\n' };
    }
    if (command.includes('show-user')) {
      const state = enabled ? 'Linger=yes' : (lingerStates.shift() ?? 'Linger=no');
      return { stdout: `${state}\n` };
    }
    return { code: 127 };
  };
}

const PAIR_LINK: SshSetupLink = {
  kind: 'pair',
  pendingId: 'pending-1',
  machineKind: 'machine',
  label: 'build-box',
  existingId: null,
};

function harness(
  options: Partial<FakeOptions> & { script?: Script; deps?: Partial<SshSetupRunnerDeps> } = {},
) {
  const events: SshSetupEvent[] = [];
  const clients: FakeClient[] = [];
  const files: Record<string, string> = {
    '/home/me/.ssh/known_hosts': KNOWN,
    '/home/me/.ssh/id_ed25519': 'PRIVATE KEY',
  };
  const holdLink = vi.fn<SshSetupRunnerDeps['holdLink']>(async () => PAIR_LINK);
  const discardLink = vi.fn<NonNullable<SshSetupRunnerDeps['discardLink']>>();
  const parseKey = vi.fn<SshSetupRunnerDeps['parseKey']>(
    (_data, passphrase) => passphrase === undefined || passphrase === PASSPHRASE,
  );
  const runner = createSshSetupRunner({
    createClient: (): SshClientLike => {
      const client = new FakeClient({ exec: server(options.script), ...options });
      clients.push(client);
      return client;
    },
    readFile: async (path) => {
      if (!(path in files)) throw new Error('ENOENT');
      return Buffer.from(files[path]);
    },
    homeDir: '/home/me',
    env: { SSH_AUTH_SOCK: '/tmp/agent.sock' },
    platform: 'linux',
    parseKey,
    holdLink,
    discardLink,
    emit: (event) => events.push(event),
    newRunId: () => 'run-1',
    ...options.deps,
  });
  const terminal = () => events.find((e) => e.type === 'done' || e.type === 'failed');
  const settle = async () => {
    for (let i = 0; i < 200 && !terminal(); i++) await new Promise((r) => setImmediate(r));
    return terminal();
  };
  return { runner, events, clients, holdLink, discardLink, parseKey, settle, files };
}

const params = (overrides: Partial<SshSetupStartParams> = {}): SshSetupStartParams => ({
  host: 'box',
  port: 22,
  username: 'dev',
  auth: { method: 'password', password: PASSWORD },
  target: 'backend',
  ...overrides,
});

const steps = (events: SshSetupEvent[]) =>
  events.flatMap((event) => (event.type === 'step' ? [event.step] : []));
const logLines = (events: SshSetupEvent[]) =>
  events.flatMap((event) => (event.type === 'log' ? event.lines : []));

function expectNoSecretsEmitted(events: SshSetupEvent[]) {
  const json = JSON.stringify(events);
  for (const secret of [PASSWORD, PASSPHRASE, PAIR_TOKEN, NODE_SECRET, 'intent://', 'INTENT_LINK'])
    expect(json).not.toContain(secret);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ssh setup runner: success', () => {
  it('installs, captures the marker link and holds it', async () => {
    const h = harness();
    expect(h.runner.start(params())).toEqual({ ok: true, runId: 'run-1' });
    const end = await h.settle();
    expect(end).toEqual({
      runId: 'run-1',
      type: 'done',
      result: { link: PAIR_LINK, lingerUser: null, existing: false, remoteTurnedOn: false },
    });
    expect(steps(h.events)).toEqual(['connecting', 'installing', 'starting', 'pairing', 'adding']);
    expect(h.holdLink).toHaveBeenCalledWith(PAIR_URI, 'build-box');
    expect(h.clients[0].commands).toContain(installCommand('backend'));
    expect(installCommand('backend')).toContain('INTENTD_DAEMON_MODE=full');
    expect(h.clients[0].commands.some((c) => c.startsWith('INTENTD='))).toBe(false);
    expect(logLines(h.events)).toContain(
      'install.sh: waiting for the daemon to respond (first start downloads the daemon binary)...',
    );
    expect(h.clients[0].ended).toBe(true);
    expect(h.runner.activeRunId()).toBeNull();
    expectNoSecretsEmitted(h.events);
  });

  it('runs the installer without a PTY with the env inline', async () => {
    const h = harness({
      script: { install: { stdout: installerOutput(NODE_URI, { node: true }) } },
    });
    h.runner.start(params({ target: 'node' }));
    await h.settle();
    const install = h.clients[0].commands.find((c) => c.includes('install.sh'));
    expect(install).toBe(
      '(curl -fsSL https://github.com/intent-hq/intentd-releases/releases/download/sitter-latest/install.sh' +
        ' || wget -qO- https://github.com/intent-hq/intentd-releases/releases/download/sitter-latest/install.sh)' +
        ' | INTENTD_INSTALL_SERVICE=1 INTENTD_PAIR=1 INTENTD_LINK_MARKER=1 INTENTD_DAEMON_MODE=node sh',
    );
    expect(h.holdLink).toHaveBeenCalledWith(NODE_URI, 'build-box');
    expect(steps(h.events)).toContain('pairing');
    expectNoSecretsEmitted(h.events);
  });

  it('falls back to `intentd pair` when an older installer prints no marker', async () => {
    const h = harness({ script: { install: { stdout: installerOutput(null) } } });
    h.runner.start(params());
    expect((await h.settle())?.type).toBe('done');
    const pair = h.clients[0].commands.find((c) => c.startsWith('INTENTD='));
    expect(pair).toContain('/usr/local/bin/intentd');
    expect(pair).toContain('$HOME/.local/bin/intentd');
    expect(pair).toContain('pair --yes --tunnel');
    expect(h.holdLink).toHaveBeenCalledWith(PAIR_URI, 'build-box');
    expectNoSecretsEmitted(h.events);
  });

  it('falls back to `intentd pair --node` for a node', async () => {
    const h = harness({
      script: {
        install: { stdout: installerOutput(null, { node: true }) },
        pair: { stdout: PAIR_NODE_OUTPUT },
      },
    });
    h.runner.start(params({ target: 'node' }));
    expect((await h.settle())?.type).toBe('done');
    const pair = h.clients[0].commands.find((c) => c.startsWith('INTENTD='));
    expect(pair).toContain('pair --node --tunnel --yes');
    expect(h.holdLink).toHaveBeenCalledWith(NODE_URI, 'build-box');
    expectNoSecretsEmitted(h.events);
  });

  it('uses a URL line an older installer printed instead of pairing again', async () => {
    const h = harness({
      script: { install: { stdout: installerOutput(null, { withPairOutput: true }) } },
    });
    h.runner.start(params());
    expect((await h.settle())?.type).toBe('done');
    expect(h.clients[0].commands.some((c) => c.startsWith('INTENTD='))).toBe(false);
    expect(h.holdLink).toHaveBeenCalledWith(PAIR_URI, 'build-box');
    expectNoSecretsEmitted(h.events);
  });
});

describe('ssh setup runner: start', () => {
  it('emits nothing until the next tick after start returns', async () => {
    const deferred: (() => void)[] = [];
    const h = harness({ deps: { defer: (callback) => void deferred.push(callback) } });
    expect(h.runner.start(params())).toEqual({ ok: true, runId: 'run-1' });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(h.events).toEqual([]);
    expect(h.clients).toHaveLength(0);
    expect(deferred).toHaveLength(1);
    deferred[0]();
    expect((await h.settle())?.type).toBe('done');
    expect(h.events[0]).toEqual({ runId: 'run-1', type: 'step', step: 'connecting' });
  });

  it('defaults to setImmediate', async () => {
    const h = harness();
    h.runner.start(params());
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(h.events).toEqual([]);
    await new Promise((r) => setImmediate(r));
    expect(h.events[0]).toEqual({ runId: 'run-1', type: 'step', step: 'connecting' });
  });

  it('a run cancelled before its first tick emits nothing', async () => {
    const h = harness();
    h.runner.start(params());
    h.runner.cancel('run-1');
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    expect(h.events).toEqual([]);
    expect(h.clients).toHaveLength(0);
  });
});

describe('ssh setup runner: failures', () => {
  it('refuses an unsupported OS', async () => {
    const h = harness({ script: { os: 'FreeBSD' } });
    h.runner.start(params());
    expect(await h.settle()).toEqual({
      runId: 'run-1',
      type: 'failed',
      code: 'unsupported-os',
      step: 'connecting',
      os: 'FreeBSD',
    });
    expect(h.clients[0].commands.some((c) => c.includes('install.sh'))).toBe(false);
  });

  it('reports a failed installer', async () => {
    const h = harness({ script: { install: { stdout: 'install.sh: error: no curl\n', code: 1 } } });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({
      type: 'failed',
      code: 'install-failed',
      step: 'installing',
    });
    expect(h.holdLink).not.toHaveBeenCalled();
  });

  it('reports a failed fallback pair as install-failed', async () => {
    const h = harness({
      script: { install: { stdout: installerOutput(null) }, pair: { stdout: '', code: 127 } },
    });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({
      type: 'failed',
      code: 'install-failed',
      step: 'pairing',
    });
  });

  it('reports no link when the fallback prints none', async () => {
    const h = harness({
      script: { install: { stdout: installerOutput(null) }, pair: { stdout: 'error: nope\n' } },
    });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'failed', code: 'no-link', step: 'pairing' });
  });

  it('reports a rejected link (null or a throw)', async () => {
    for (const hold of [async () => null, async () => Promise.reject(new Error('x'))]) {
      const h = harness({ deps: { holdLink: vi.fn(hold) } });
      h.runner.start(params());
      expect(await h.settle()).toMatchObject({
        type: 'failed',
        code: 'link-rejected',
        step: 'adding',
      });
    }
  });

  it.each([
    [{ code: 'ECONNREFUSED' }, 'unreachable'],
    [{ code: 'ENOTFOUND' }, 'unreachable'],
    [{ code: 'EHOSTUNREACH' }, 'unreachable'],
    [{ code: 'ETIMEDOUT' }, 'unreachable'],
    [{ level: 'client-timeout' }, 'unreachable'],
    [{ level: 'client-authentication' }, 'auth-refused'],
    [{ level: 'protocol' }, 'failed'],
  ] as const)('maps the ssh2 error %o to %s', async (fields, code) => {
    const error: SshClientError = Object.assign(new Error('boom'), fields);
    expect(sshErrorCode(error)).toBe(code);
    const h = harness({ connectError: error });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'failed', code, step: 'connecting' });
    expectNoSecretsEmitted(h.events);
  });

  it('needs an agent for agent sign-in', async () => {
    const h = harness({ deps: { env: {} } });
    h.runner.start(params({ auth: { method: 'agent' } }));
    expect(await h.settle()).toMatchObject({ type: 'failed', code: 'no-agent' });
    expect(h.clients).toHaveLength(0);
  });

  it('signs in with the agent socket, or pageant on Windows', async () => {
    const h = harness();
    h.runner.start(params({ auth: { method: 'agent' } }));
    await h.settle();
    expect(h.clients[0].config?.agent).toBe('/tmp/agent.sock');

    const w = harness({ deps: { env: {}, platform: 'win32' } });
    w.runner.start(params({ auth: { method: 'agent' } }));
    expect((await w.settle())?.type).toBe('done');
    expect(w.clients[0].config?.agent).toBe('pageant');
  });

  it('reads the key file with ~ expanded and the passphrase', async () => {
    const h = harness();
    h.runner.start(
      params({ auth: { method: 'key', keyPath: '~/.ssh/id_ed25519', passphrase: PASSPHRASE } }),
    );
    expect((await h.settle())?.type).toBe('done');
    expect(h.clients[0].config?.privateKey?.toString()).toBe('PRIVATE KEY');
    expect(h.clients[0].config?.passphrase).toBe(PASSPHRASE);
    expectNoSecretsEmitted(h.events);
  });

  it('reports an unreadable key file or a wrong passphrase', async () => {
    const missing = harness();
    missing.runner.start(params({ auth: { method: 'key', keyPath: '~/.ssh/nope' } }));
    expect(await missing.settle()).toMatchObject({ type: 'failed', code: 'key-unreadable' });

    const wrong = harness();
    wrong.runner.start(
      params({ auth: { method: 'key', keyPath: '~/.ssh/id_ed25519', passphrase: 'wrong' } }),
    );
    expect(await wrong.settle()).toMatchObject({ type: 'failed', code: 'key-unreadable' });
    expect(wrong.clients).toHaveLength(0);
  });

  it('answers keyboard-interactive prompts with the password', async () => {
    const h = harness();
    h.runner.start(params());
    await h.settle();
    const answers: string[][] = [];
    h.clients[0].emit(
      'keyboard-interactive',
      '',
      '',
      '',
      [{ prompt: 'Password:' }],
      (a: string[]) => answers.push(a),
    );
    expect(answers).toEqual([[PASSWORD]]);
  });

  it('sends the password once: a second prompt (a one-time code) gets nothing', async () => {
    const h = harness();
    h.runner.start(params());
    await h.settle();
    const answers: string[][] = [];
    const ask = (prompt: string, echo = false) =>
      h.clients[0].emit('keyboard-interactive', '', '', '', [{ prompt, echo }], (a: string[]) =>
        answers.push(a),
      );
    ask('Password:');
    ask('Verification code:');
    ask('Password:');
    expect(answers).toEqual([[PASSWORD], [], []]);
  });

  it('never sends the password to a prompt that does not ask for one', async () => {
    const h = harness();
    h.runner.start(params());
    await h.settle();
    const answers: string[][] = [];
    const ask = (prompt: string) =>
      h.clients[0].emit(
        'keyboard-interactive',
        '',
        '',
        '',
        [{ prompt, echo: false }],
        (a: string[]) => answers.push(a),
      );
    ask('Verification code:');
    ask('One-time password (OTP):');
    ask("ci@build's password: ");
    expect(answers).toEqual([[], [], [PASSWORD]]);
  });

  it('runs every command under sh, whatever the login shell is', async () => {
    const h = harness();
    h.runner.start(params());
    await h.settle();
    expect(h.clients[0].sent.length).toBeGreaterThan(0);
    for (const sent of h.clients[0].sent) expect(sent).toMatch(/^sh -c '/);
  });
});

describe('ssh setup runner: host keys', () => {
  it('asks for the key types known_hosts records for the host first', async () => {
    const h = harness();
    h.files['/home/me/.ssh/known_hosts'] = `box ssh-rsa ${HOST_KEY.toString('base64')}\n`;
    h.files['/etc/ssh/ssh_known_hosts'] =
      `box ecdsa-sha2-nistp256 ${TEST_HOST_KEYS.ecdsa.toString('base64')}\n`;
    h.runner.start(params());
    await h.settle();
    expect(h.clients[0].config?.algorithms?.serverHostKey).toMatchObject({
      prepend: ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa', 'ecdsa-sha2-nistp256'],
    });
  });

  it('refuses an ed25519 key from a host known only by an ecdsa key', async () => {
    const h = harness();
    h.files['/home/me/.ssh/known_hosts'] = '';
    h.files['/etc/ssh/ssh_known_hosts'] =
      `box ecdsa-sha2-nistp256 ${TEST_HOST_KEYS.ecdsa.toString('base64')}\n`;
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'failed', code: 'host-key-mismatch' });
    expect(h.events.some((e) => e.type === 'host-key')).toBe(false);
  });

  it('asks about an unknown key and continues when trusted', async () => {
    const h = harness();
    h.files['/home/me/.ssh/known_hosts'] = '';
    h.runner.start(params());
    for (let i = 0; i < 20 && !h.events.some((e) => e.type === 'host-key'); i++)
      await new Promise((r) => setImmediate(r));
    expect(h.events.find((e) => e.type === 'host-key')).toEqual({
      runId: 'run-1',
      type: 'host-key',
      fingerprint: sha256Fingerprint(HOST_KEY),
      algorithm: 'ssh-ed25519',
    });
    expect(h.runner.trust('other-run', true)).toBe(false);
    expect(h.runner.trust('run-1', true)).toBe(true);
    expect((await h.settle())?.type).toBe('done');
  });

  it('stops when the user declines an unknown key', async () => {
    const h = harness();
    h.files['/home/me/.ssh/known_hosts'] = '';
    h.runner.start(params());
    for (let i = 0; i < 20 && !h.events.some((e) => e.type === 'host-key'); i++)
      await new Promise((r) => setImmediate(r));
    h.runner.trust('run-1', false);
    expect(await h.settle()).toMatchObject({
      type: 'failed',
      code: 'host-key-declined',
      step: 'connecting',
    });
  });

  it('refuses a key that differs from known_hosts', async () => {
    const h = harness({ hostKey: OTHER_KEY });
    h.runner.start(params());
    expect(await h.settle()).toEqual({
      runId: 'run-1',
      type: 'failed',
      code: 'host-key-mismatch',
      step: 'connecting',
      fingerprint: sha256Fingerprint(OTHER_KEY),
    });
    expect(h.events.some((e) => e.type === 'host-key')).toBe(false);
  });

  it('does not count the user deciding against the connect timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = harness();
    h.files['/home/me/.ssh/known_hosts'] = '';
    h.runner.start(params());
    await vi.advanceTimersByTimeAsync(10);
    expect(h.events.some((e) => e.type === 'host-key')).toBe(true);
    await vi.advanceTimersByTimeAsync(SSH_SETUP_TIMEOUTS.connectMs * 3);
    expect(h.events.some((e) => e.type === 'failed')).toBe(false);
    h.runner.trust('run-1', true);
    await vi.advanceTimersByTimeAsync(10);
    expect(h.events.at(-1)?.type).toBe('done');
  });
});

describe('ssh setup runner: timeouts and cancel', () => {
  it('gives up after 2 minutes of installer silence', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = harness({ script: { install: 'hang' } });
    h.runner.start(params());
    await vi.advanceTimersByTimeAsync(10);
    expect(steps(h.events)).toContain('installing');
    await vi.advanceTimersByTimeAsync(SSH_SETUP_TIMEOUTS.installSilenceMs - 1_000);
    expect(h.events.some((e) => e.type === 'failed')).toBe(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.events.at(-1)).toMatchObject({ type: 'failed', code: 'no-link', step: 'installing' });
    expect(h.clients[0].ended).toBe(true);
    expect(h.runner.activeRunId()).toBeNull();
  });

  it('gives pairing 3 minutes of silence', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = harness({ script: { install: 'hang' } });
    h.runner.start(params());
    await vi.advanceTimersByTimeAsync(10);
    const channel = h.clients[0].channels.at(-1)!;
    channel.emit('data', Buffer.from('install.sh: pairing — the link below adds this computer\n'));
    await vi.advanceTimersByTimeAsync(SSH_SETUP_TIMEOUTS.installSilenceMs + 30_000);
    expect(h.events.some((e) => e.type === 'failed')).toBe(false);
    await vi.advanceTimersByTimeAsync(SSH_SETUP_TIMEOUTS.pairingSilenceMs);
    expect(h.events.at(-1)).toMatchObject({ type: 'failed', code: 'no-link', step: 'pairing' });
  });

  it('gives up after 10 minutes overall even with output', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = harness({ script: { install: 'hang' } });
    h.runner.start(params());
    await vi.advanceTimersByTimeAsync(10);
    const channel = h.clients[0].channels.at(-1)!;
    for (let minute = 0; minute < 11 && !h.events.some((e) => e.type === 'failed'); minute++) {
      channel.emit('data', Buffer.from('install.sh: still working\n'));
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(h.events.at(-1)).toMatchObject({ type: 'failed', code: 'no-link' });
  });

  it('batches log lines', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = harness({ script: { install: 'hang' } });
    h.runner.start(params());
    await vi.advanceTimersByTimeAsync(10);
    const channel = h.clients[0].channels.at(-1)!;
    channel.emit('data', Buffer.from('one\ntwo\nthr'));
    channel.emit('data', Buffer.from('ee\n'));
    expect(h.events.some((e) => e.type === 'log')).toBe(false);
    await vi.advanceTimersByTimeAsync(SSH_SETUP_TIMEOUTS.logBatchMs);
    expect(h.events.filter((e) => e.type === 'log')).toEqual([
      { runId: 'run-1', type: 'log', lines: ['one', 'two', 'three'] },
    ]);
  });

  it('cancel closes the client at once and emits nothing after', async () => {
    const h = harness({ script: { install: 'hang' } });
    h.runner.start(params());
    for (let i = 0; i < 50 && !steps(h.events).includes('installing'); i++)
      await new Promise((r) => setImmediate(r));
    const before = h.events.length;
    expect(h.runner.cancel('other')).toBe(false);
    expect(h.runner.cancel('run-1')).toBe(true);
    expect(h.clients[0].ended).toBe(true);
    expect(h.runner.activeRunId()).toBeNull();
    const channel = h.clients[0].channels.at(-1)!;
    expect(channel.signals).toEqual(['KILL']);
    channel.emit('data', Buffer.from(`${installerOutput(PAIR_URI)}`));
    channel.emit('close', 0);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    expect(h.events.length).toBe(before);
    expect(h.holdLink).not.toHaveBeenCalled();
  });

  it('cancel during the host-key question emits nothing', async () => {
    const h = harness();
    h.files['/home/me/.ssh/known_hosts'] = '';
    h.runner.start(params());
    for (let i = 0; i < 20 && !h.events.some((e) => e.type === 'host-key'); i++)
      await new Promise((r) => setImmediate(r));
    const before = h.events.length;
    h.runner.cancel('run-1');
    expect(h.runner.trust('run-1', true)).toBe(false);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    expect(h.events.length).toBe(before);
  });

  it('discards a link held after the run was cancelled', async () => {
    let release: (link: SshSetupLink) => void = () => {};
    const holdLink = vi.fn(
      () =>
        new Promise<SshSetupLink>((resolve) => {
          release = resolve;
        }),
    );
    const h = harness({ deps: { holdLink } });
    h.runner.start(params());
    for (let i = 0; i < 50 && !holdLink.mock.calls.length; i++)
      await new Promise((r) => setImmediate(r));
    const before = h.events.length;
    h.runner.cancel('run-1');
    release(PAIR_LINK);
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    expect(h.discardLink).toHaveBeenCalledWith(PAIR_LINK);
    expect(h.events.length).toBe(before);
  });

  it('runs one setup at a time', async () => {
    const h = harness({ script: { install: 'hang' } });
    expect(h.runner.start(params()).ok).toBe(true);
    expect(h.runner.start(params())).toEqual({ ok: false, code: 'busy' });
    h.runner.cancel('run-1');
    expect(h.runner.start(params()).ok).toBe(true);
  });
});

describe('ssh setup runner: after install', () => {
  it('reports lingering still off', async () => {
    const h = harness({ script: { linger: ['Linger=no', 'Linger=no'] } });
    h.runner.start(params());
    const end = await h.settle();
    expect(end).toMatchObject({ type: 'done', result: { lingerUser: 'dev' } });
    expect(h.clients[0].commands).toContain('sudo -n loginctl enable-linger "$(id -un)"');
  });

  it('does not touch sudo when lingering is on', async () => {
    const h = harness({ script: { linger: ['Linger=yes'] } });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done', result: { lingerUser: null } });
    expect(h.clients[0].commands.some((c) => c.includes('enable-linger'))).toBe(false);
  });

  it('turns lingering on with passwordless sudo', async () => {
    const h = harness({ script: { linger: ['Linger=no'], sudoEnables: true } });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done', result: { lingerUser: null } });
    expect(h.clients[0].commands.some((c) => c.includes('enable-linger'))).toBe(true);
  });

  it('refuses a Mac: SSH setup supports Linux only', async () => {
    const h = harness({ script: { os: 'Darwin' } });
    h.runner.start(params());
    expect(await h.settle()).toEqual({
      runId: 'run-1',
      type: 'failed',
      code: 'unsupported-os',
      step: 'connecting',
      os: 'Darwin',
    });
    expect(h.clients[0].commands.some((c) => c.includes('install.sh'))).toBe(false);
  });
});

describe('ssh setup runner: intentd already installed', () => {
  const unitDir = { exec: '"/opt/intent bin/intentd" serve', dataDir: '/srv/intent data' };
  const existing = (over: Partial<Existing> = {}): Existing => ({
    binary: '/opt/intent bin/intentd',
    unit: unitDir,
    running: true,
    ...over,
  });
  const intentdCalls = (h: ReturnType<typeof harness>) =>
    h.clients[0].commands.filter(
      (c) => c.includes("'/opt/intent bin/intentd'") && !c.startsWith('for p in'),
    );

  it('reads the unit: quoted binary and data dir', () => {
    expect(parseExecStart('"/opt/intent bin/intentd" serve')).toBe('/opt/intent bin/intentd');
    expect(parseExecStart('/usr/bin/intentd serve --flag')).toBe('/usr/bin/intentd');
    expect(parseExecStart('-"/a\\"b/intentd" serve')).toBe('/a"b/intentd');
    expect(
      parseExistingInstall('unit=1\nexec="/x/intentd" serve\nenv=\"INTENTD_DATA_DIR=/d 100%%\"'),
    ).toEqual({ unit: true, execPath: '/x/intentd', dataDir: '/d 100%' });
    expect(parseExistingInstall('')).toEqual({ unit: false, execPath: null, dataDir: null });
  });

  it("reads systemd's view: any unit path, drop-ins, quoted and escaped values", () => {
    expect(
      parseExistingInstall(
        [
          'unit=1',
          'execshow={ path=/usr/bin/intentd ; argv[]=/usr/bin/intentd serve ; ignore_errors=no }',
          'env=FOO=1 "INTENTD_DATA_DIR=/srv/a\\x20b/\\"q\\"" BAR=2',
        ].join('\n'),
      ),
    ).toEqual({ unit: true, execPath: '/usr/bin/intentd', dataDir: '/srv/a b/"q"' });
    expect(environmentWords('A=1 "B=x y" C=\\\\z')).toEqual(['A=1', 'B=x y', 'C=\\z']);
  });

  it('reads a setting from its first line, not its details', () => {
    const out = 'server.tunnel.enabled = true\n  type: boolean\n  default: false\n';
    expect(settingEnabled(out, 'server.tunnel.enabled')).toBe(true);
    expect(settingEnabled(out, 'server.wsApi.enabled')).toBe(false);
    expect(
      settingEnabled('server.wsApi.enabled = false\n  default: true\n', 'server.wsApi.enabled'),
    ).toBe(false);
  });

  it('pairs a running backend without installing, restarting or changing it', async () => {
    const h = harness({ script: { existing: existing() } });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({
      type: 'done',
      result: { link: PAIR_LINK, existing: true, remoteTurnedOn: false, lingerUser: null },
    });
    const commands = h.clients[0].commands;
    expect(commands.some((c) => c.includes('install.sh'))).toBe(false);
    expect(
      commands.some((c) => /restart|daemon\.mode|systemctl --user start| start$/.test(c)),
    ).toBe(false);
    expect(steps(h.events)).toEqual(['connecting', 'found', 'pairing', 'adding']);
    expect(h.holdLink).toHaveBeenCalledWith(PAIR_URI, 'build-box');
    for (const call of intentdCalls(h))
      expect(call.startsWith("INTENTD_DATA_DIR='/srv/intent data' ")).toBe(true);
    expect(commands).toContain(
      "INTENTD_DATA_DIR='/srv/intent data' '/opt/intent bin/intentd' pair --yes --tunnel",
    );
  });

  it('pairs a node on the node card, still without changing its mode', async () => {
    const h = harness({
      script: { existing: existing({ pair: { stdout: PAIR_NODE_OUTPUT } }) },
    });
    h.runner.start(params({ target: 'node' }));
    expect(await h.settle()).toMatchObject({ type: 'done', result: { existing: true } });
    expect(h.holdLink).toHaveBeenCalledWith(NODE_URI, 'build-box');
    expect(h.clients[0].commands.some((c) => c.endsWith('pair --node --tunnel --yes'))).toBe(true);
    expect(h.clients[0].commands.some((c) => c.includes('daemon.mode'))).toBe(false);
  });

  it('starts a stopped unit through systemd, never a second daemon', async () => {
    const h = harness({ script: { existing: existing({ running: false }) } });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done' });
    const commands = h.clients[0].commands;
    expect(commands.some((c) => c.includes('systemctl --user start intentd'))).toBe(true);
    expect(commands.some((c) => c.endsWith(' start'))).toBe(false);
    expect(steps(h.events)).toEqual(['connecting', 'found', 'starting', 'pairing', 'adding']);
  });

  it('waits for a unit that systemd reports active instead of starting it again', async () => {
    const h = harness({ script: { existing: existing({ running: false, active: true }) } });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done' });
    expect(h.clients[0].commands.some((c) => c.includes('systemctl --user start'))).toBe(false);
  });

  it('starts a stopped install without a unit with intentd start', async () => {
    const h = harness({
      script: {
        existing: existing({ unit: undefined, binary: '/opt/intent bin/intentd', running: false }),
      },
    });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done' });
    expect(h.clients[0].commands).toContain("'/opt/intent bin/intentd' start");
  });

  it('reports a build without start, and one that does not come up', async () => {
    const noStart = harness({
      script: {
        existing: existing({
          unit: undefined,
          running: false,
          start: { code: 2, stderr: "error: unrecognized subcommand 'start'\n" },
        }),
      },
    });
    noStart.runner.start(params());
    expect(await noStart.settle()).toMatchObject({
      type: 'failed',
      code: 'no-start',
      step: 'starting',
    });

    const down = harness({ script: { existing: existing({ running: false, comesUp: false }) } });
    down.runner.start(params());
    expect(await down.settle()).toMatchObject({ type: 'failed', code: 'did-not-start' });
  });

  it.each([
    [
      'clap without --tunnel',
      { code: 2, stderr: "error: unexpected argument '--tunnel' found\n" },
      'too-old',
    ],
    [
      'clap without --node',
      { code: 2, stderr: "error: unexpected argument '--node' found\n" },
      'too-old',
    ],
    [
      'no node invites',
      { code: 1, stderr: 'Error: cannot create a node invite: Method not found\n' },
      'too-old',
    ],
    [
      'orchestrator',
      {
        code: 1,
        stderr:
          'Error: cannot create a node invite: node invites is off: this backend runs agents only on other machines\n',
      },
      'orchestrator',
    ],
    ['other', { code: 1, stderr: 'Error: the tunnel did not come up\n' }, 'pair-failed'],
  ] as const)('maps a pair failure (%s)', async (_name, reply, code) => {
    const h = harness({ script: { existing: existing({ pair: reply }) } });
    h.runner.start(params({ target: 'node' }));
    expect(await h.settle()).toMatchObject({ type: 'failed', code, step: 'pairing' });
    expect(h.clients[0].commands.some((c) => c.includes('install.sh'))).toBe(false);
  });

  it('says when pairing turned on only the tunnel', async () => {
    const h = harness({
      script: { existing: existing({ settings: [true, false], settingsAfter: [true, true] }) },
    });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done', result: { remoteTurnedOn: true } });
  });

  it('does not say so when nothing changed', async () => {
    const h = harness({ script: { existing: existing({ settings: [true, true] }) } });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done', result: { remoteTurnedOn: false } });
  });

  it('uses a unit systemd reports from another path, with the data dir from a drop-in', async () => {
    const h = harness({
      script: {
        existing: existing({
          binary: '/usr/bin/intentd',
          unit: { exec: '/usr/bin/intentd', dataDir: '/srv/d', shown: true },
          running: false,
        }),
      },
    });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done' });
    const commands = h.clients[0].commands;
    expect(commands.some((c) => c.includes('systemctl --user start intentd'))).toBe(true);
    expect(commands.some((c) => c.endsWith(' start') && !c.includes('systemctl'))).toBe(false);
    expect(commands).toContain("INTENTD_DATA_DIR='/srv/d' '/usr/bin/intentd' pair --yes --tunnel");
  });

  it('never starts a second daemon beside one it cannot reach', async () => {
    const h = harness({
      script: { existing: existing({ unit: undefined, running: false, elsewhere: true }) },
    });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'failed', code: 'running-elsewhere' });
    expect(h.clients[0].commands.some((c) => c.endsWith(' start'))).toBe(false);
  });

  it('says when pairing turned on remote connections or the tunnel', async () => {
    const h = harness({
      script: { existing: existing({ settings: [true, false], settingsAfter: [true, true] }) },
    });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done', result: { remoteTurnedOn: true } });
  });

  it('still checks lingering, and never logs the token from pair', async () => {
    const h = harness({ script: { existing: existing(), linger: ['Linger=no'] } });
    h.runner.start(params());
    expect(await h.settle()).toMatchObject({ type: 'done', result: { lingerUser: 'dev' } });
    expect(JSON.stringify(h.events)).not.toContain(PAIR_TOKEN);
    expect(JSON.stringify(h.events)).not.toContain('intent://pair?');
  });
});
