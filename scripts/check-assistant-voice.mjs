#!/usr/bin/env node
/**
 * macOS end-to-end check of the hands-free Assistant panel and
 * `localAssistantMessageRequested`, in the built app with a Bench package:
 *
 *   pnpm run build
 *   node scripts/check-assistant-voice.mjs <intent-view.zip> [evidence dir]
 *
 * It starts two throwaway daemons (this machine and a "remote" one) with the
 * mock agent, an app profile of its own, and speech from `say`. The meter, the
 * recorder, IPC and both daemons are real. Only the microphone and the
 * transcript text are supplied. INTENTD_BIN names the daemon to run.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { _electron as electron } from '@playwright/test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { electronLaunchOptions } from './headless-electron-lib.mjs';

const [, , benchZip, evidenceArg] = process.argv;
if (!benchZip) throw new Error('Usage: check-assistant-voice.mjs <intent-view.zip> [evidence dir]');
const appDir = path.resolve(import.meta.dirname, '..');
const intentd =
  process.env.INTENTD_BIN ?? '/Applications/Intent.app/Contents/Resources/intentd/intentd';
// Unix socket paths are short, so not the (long) macOS temporary directory.
const root = fs.mkdtempSync('/tmp/iv-');
const evidence = path.resolve(evidenceArg ?? path.join(appDir, '.demo-artifacts/assistant-voice'));
fs.mkdirSync(evidence, { recursive: true });
fs.mkdirSync(path.join(root, 'home'));
const stops = [];

async function until(what, read, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await sleep(100);
  }
}

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

async function startDaemon(name) {
  const dataDir = path.join(root, name);
  const port = await freePort();
  fs.mkdirSync(dataDir);
  fs.writeFileSync(
    path.join(dataDir, 'config.toml'),
    `[server]\nbindAddress = "127.0.0.1"\n[server.wsApi]\nenabled = true\nport = ${port}\n`,
  );
  const behaviorFile = path.join(root, `${name}.json`);
  fs.writeFileSync(behaviorFile, JSON.stringify({ response: `Reply from ${name}` }));
  const env = {
    PATH: process.env.PATH,
    HOME: path.join(root, 'home'),
    INTENTD_DATA_DIR: dataDir,
    INTENTD_WORKSPACES_DIR: path.join(root, `${name}-workspaces`),
    INTENTD_SECRETS_FILE: path.join(root, `${name}-secrets.json`),
    INTENTD_DISABLE_TELEMETRY: '1',
    INTENTD_TCP_PORT: String(port),
    MOCK_AGENT_SCRIPT_PATH: path.join(appDir, 'e2e/mock-acp-agent.js'),
    MOCK_AGENT_BEHAVIOR_FILE: behaviorFile,
    MOCK_AGENT_SESSION_MCP: '1',
    MOCK_AGENT_DELAY_MS: '0',
  };
  const log = fs.openSync(path.join(root, `${name}.log`), 'w');
  const child = spawn(intentd, ['serve'], { env, stdio: ['ignore', log, log] });
  stops.push(async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), sleep(10_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  const call = (method, params = {}) =>
    JSON.parse(
      execFileSync(intentd, ['call', method, '--params', JSON.stringify(params)], {
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  const socket = path.join(dataDir, 'intentd.sock');
  await until(`${name} daemon`, () => {
    try {
      return call('settings.list');
    } catch {
      return null;
    }
  });
  execFileSync(intentd, ['settings', 'providers.enabled', '{"mock":true}'], { env });
  execFileSync(intentd, ['settings', 'model.defaultProvider', 'mock'], { env });
  return { name, port, socket, behaviorFile, call };
}

/** The given package, which also hands its host SDK to this check. */
function writeProbePackage() {
  const files = unzipSync(fs.readFileSync(benchZip));
  const shell = strFromU8(files['shell.js']);
  files['shell.js'] = strToU8(
    `(sdk)=>{if(!sdk.frameOnly)globalThis.benchSdk=sdk;return (${shell})(sdk)}`,
  );
  const dir = path.join(root, 'view');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'intent-view.zip'), zipSync(files));
  return dir;
}

function speechWav(text) {
  const file = path.join(root, 'speech.wav');
  execFileSync('/usr/bin/say', ['-o', file, '--data-format=LEI16@48000', text]);
  return fs.readFileSync(file).toString('base64');
}

async function pageOf(app, connection) {
  return until(`the ${connection} view`, async () => {
    for (const page of app.context().pages()) {
      if (!/^app:\/\/workspaces\/(?!dock|frame)/.test(page.url())) continue;
      const id = await page
        .evaluate(async () => {
          if (document.getElementById('splash')) return null;
          return (await window.electronAPI.invoke('connections:list', {})).windowBackendId;
        })
        .catch(() => null);
      if (id === connection) return page;
    }
    return null;
  });
}

/** A workspace with one mock agent, so nothing reaches a real provider. */
function seedWorkspace(daemon, title) {
  const { workspace } = daemon.call('workspace.create', { title });
  const { agent } = daemon.call('agent.create', {
    workspaceId: workspace.id,
    name: `${daemon.name} helper`,
    provider: 'mock',
  });
  return { workspaceId: workspace.id, agentId: agent.id };
}

async function launch(local) {
  const userDataDir = path.join(root, 'profile');
  fs.mkdirSync(userDataDir);
  fs.writeFileSync(
    path.join(userDataDir, 'local-prefs.json'),
    JSON.stringify({ labsCustomViews: true }),
  );
  const options = electronLaunchOptions({ appDir, userDataDir, socket: local.socket });
  const app = await electron.launch({
    ...options,
    args: [
      ...options.args,
      '--use-mock-keychain',
      // For a page that opens the microphone before this check can replace it.
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
    ],
    env: { ...options.env, MOCK_AGENT_SCRIPT_PATH: path.join(appDir, 'e2e/mock-acp-agent.js') },
    timeout: 60_000,
  });
  stops.push(async () => {
    const child = app.process();
    await Promise.race([app.close().catch(() => {}), sleep(15_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  return app;
}

/** Choose the package folder and approve it, and answer transcriptions from a script. */
function prepareMain(app, viewDir) {
  return app.evaluate(({ dialog, ipcMain }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    globalThis.transcripts = [];
    globalThis.transcribed = [];
    const next = () => {
      const text = globalThis.transcripts.shift() ?? '';
      globalThis.transcribed.push(text);
      return text;
    };
    // The panel uses macOS dictation when this Electron may use it, and the daemon otherwise.
    ipcMain.removeHandler('voice:transcribe-local');
    ipcMain.handle('voice:transcribe-local', () => ({
      success: true,
      text: next(),
      durationMs: null,
    }));
    const channel = 'backend:request';
    const request = ipcMain._invokeHandlers.get(channel);
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, payload) => {
      if (payload?.method !== 'voice.transcribe') return request(event, payload);
      return { ok: true, result: { text: next(), durationMs: null } };
    });
  }, viewDir);
}

/** A microphone in this page that plays what `speak` gives it, over steady room noise. */
function installMicrophone(page, noise) {
  return page.evaluate((level) => {
    let context;
    let output;
    const tracks = [];
    navigator.mediaDevices.getUserMedia = async () => {
      context = new window.AudioContext();
      await context.resume();
      output = context.createMediaStreamDestination();
      const buffer = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * level;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(output);
      source.start();
      tracks.push(...output.stream.getTracks());
      return output.stream;
    };
    window.speak = async (wav) => {
      const bytes = Uint8Array.from(window.atob(wav), (char) => char.charCodeAt(0));
      const source = context.createBufferSource();
      source.buffer = await context.decodeAudioData(bytes.buffer);
      const gain = context.createGain();
      // A normal voice at a laptop microphone is far below full scale.
      gain.gain.value = 0.25;
      source.connect(gain).connect(output);
      source.start();
      await new Promise((resolve) => (source.onended = resolve));
    };
    window.micOpen = () => tracks.some((track) => track.readyState === 'live');
  }, noise);
}

const results = [];
const pass = (name) => {
  results.push(name);
  console.log('ok -', name);
};
let app;
try {
  const local = await startDaemon('local');
  const remote = await startDaemon('remote');
  const here = seedWorkspace(local, 'Local work');
  const second = seedWorkspace(local, 'Second work');
  const there = seedWorkspace(remote, 'Remote work');
  const userMessages = (daemon, workspaceId, agentId) =>
    daemon
      .call('agent.getConversation', { workspaceId, agentId })
      .messages.filter((message) => message.role === 'user')
      .map((message) => message.contentBlocks.map((block) => block.text ?? '').join(''));
  // No Assistant chat exists yet; the app makes one, and may open another.
  const asked = () =>
    local
      .call('agent.list', { workspaceId: '__chief__' })
      .agents.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
      .flatMap((agent) => userMessages(local, '__chief__', agent.id));

  app = await launch(local);
  const page = await pageOf(app, 'local');
  await prepareMain(app, writeProbePackage());
  const invoke = (target, channel, data = {}) =>
    target.evaluate(([name, value]) => window.electronAPI.invoke(name, value), [channel, data]);
  await invoke(page, 'machine-rail:installed-views', { action: 'development' });
  await invoke(page, 'machine-rail:set-desktop-view', { viewId: 'bench' });
  await page.goto(`app://workspaces/workspace/${here.workspaceId}?bench=1`);
  const shellReady = (target) =>
    until('the Bench shell', () =>
      target
        .evaluate(() => !!globalThis.benchSdk && !!document.querySelector('[data-bench]'))
        .catch(() => false),
    );
  await shellReady(page);

  // The button is in the frame, so the panel opens without a gesture in its own page.
  const frame = app
    .context()
    .pages()
    .find((candidate) => candidate.url().endsWith('/frame'));
  // Released Bench packages name it after the Assistant row, so find it by place.
  const mic = frame.locator('footer button').last();
  const panel = page.getByRole('region', { name: 'Talk to agent' });
  const field = panel.locator('textarea');
  const shot = (name, target = page) =>
    target.screenshot({ path: path.join(evidence, `${name}.png`) });
  const say = async (text, transcript = text) => {
    await app.evaluate((_electron, value) => globalThis.transcripts.push(value), transcript);
    await page.evaluate((wav) => window.speak(wav), speechWav(text));
  };
  const open = async (noise = 0.001) => {
    await installMicrophone(page, noise);
    await mic.click();
    await panel.getByText('Listening').waitFor({ timeout: 15_000 });
  };
  const text = (value) =>
    until(`the text "${value}"`, async () => (await field.inputValue()) === value, 20_000);
  const micOpen = () => page.evaluate(() => window.micOpen());

  const close = async () => {
    await panel.getByRole('button', { name: 'Close' }).click();
    await panel.waitFor({ state: 'detached' });
    assert.equal(await micOpen(), false);
  };

  const showAssistant = async () => {
    await frame.getByRole('button', { name: 'Assistant', exact: true }).first().click();
    await page.locator('[data-assistant-panels]').waitFor();
  };

  await mic.waitFor({ timeout: 45_000 });
  const helper = () => userMessages(local, here.workspaceId, here.agentId);
  await page.goto(`app://workspaces/workspace/${here.workspaceId}?bench=1&agent=${here.agentId}`);
  await shellReady(page);
  await open();
  await panel.getByText(/Send to:[\s\S]*local helper/).waitFor();
  const panelBox = () => panel.boundingBox();
  await panel.getByRole('button', { name: 'Move voice window' }).press('ArrowLeft');
  const moved = await panelBox();
  await say('Before the switch.');
  await text('Before the switch.');
  await frame.getByText('Second work', { exact: true }).first().click();
  await page.waitForURL(new RegExp(second.workspaceId));
  await panel.getByText(/Send to:[\s\S]*Second work/).waitFor({ timeout: 15_000 });
  assert.equal(await micOpen(), true);
  assert.equal(await field.inputValue(), 'Before the switch.');
  assert.deepEqual(await panelBox(), moved);
  await shot('after-workspace-switch');
  await say('After the switch.');
  await text('Before the switch. After the switch.');
  await say('Send it.');
  await until(
    'the second agent to receive it',
    () => userMessages(local, second.workspaceId, second.agentId).length === 1,
  );
  assert.equal(helper().length, 0);
  await frame.getByText('Local work', { exact: true }).first().click();
  await panel.getByText(/Send to:[\s\S]*local helper/).waitFor({ timeout: 15_000 });
  pass('a workspace switch keeps the panel, its place, the text and the microphone');
  await say('Give me a status update.');
  await text('Give me a status update.');
  await say('Send it.');
  await text('');
  await until('the agent to receive it', () => helper().length === 1);
  await say('Then run the tests.');
  await text('Then run the tests.');
  await say('Send it.');
  await until('the agent to receive both', () => helper().length === 2);
  await sleep(2_000);
  assert.deepEqual(helper(), ['Give me a status update.', 'Then run the tests.']);
  assert.equal(asked().length, 0);
  await shot('sent-to-agent');
  await showAssistant();
  await panel.getByText(/Send to:\s*Assistant/).waitFor();
  await close();
  await page.goto(`app://workspaces/workspace/${here.workspaceId}?bench=1&agent=${here.agentId}`);
  await shellReady(page);
  pass('speech goes word for word to the agent in view, and the panel follows the open chat');
  let sent = 0;
  for (const [name, noise] of [
    ['quiet room', 0.001],
    ['noisy room', 0.02],
  ]) {
    await open(noise);
    if (name === 'quiet room') {
      await panel.getByText(/Send to:[\s\S]*local helper/).waitFor();
      await panel.getByRole('button', { name: 'Clear context' }).click();
    }
    await panel.getByText(/Send to:\s*Assistant/).waitFor();
    await say('Check the failing build and tell me what broke.');
    await text('Check the failing build and tell me what broke.');
    assert.equal(asked().length, sent);
    await shot(`listening-${name.replace(' ', '-')}`);
    await say('Send it.');
    await text('');
    sent += 1;
    await until('the message', () => asked().length === sent);
    await sleep(3_000);
    assert.equal(asked().length, sent);
    assert.equal(helper().length, 2);
    for (const message of asked()) {
      assert.match(message, /^Check the failing build and tell me what broke\./);
      assert.doesNotMatch(message, /send it|Intent context/i);
    }
    assert.equal(await micOpen(), true);
    await shot(`sent-${name.replace(' ', '-')}`);
    await close();
    pass(`speech, then "send it", submits once and keeps listening (${name})`);
  }

  await open();
  await say('Send it to Bob.');
  await text('Send it to Bob.');
  await sleep(4_000);
  assert.equal(asked().length, sent);
  assert.equal(await field.inputValue(), 'Send it to Bob.');
  assert.equal(await micOpen(), true);
  pass('a "send" that is not the last word is not a command');
  await say('And then cancel.', 'and then cancel');
  await text('');
  assert.equal(await micOpen(), true);
  await say('Start with the tests.');
  await text('Start with the tests.');
  assert.equal(asked().length, sent);
  pass('"cancel" clears the text and keeps listening');
  await close();

  // macOS returns no punctuation, and no words for a noise.
  await open();
  await say('Hm.', '');
  await until('the noise to be read', () =>
    app.evaluate(() => globalThis.transcripts.length === 0),
  );
  await sleep(1_000);
  assert.equal(await micOpen(), true);
  await say(
    'Check the failing build and tell me what broke send',
    'Check the failing build and tell me what broke send',
  );
  await text('');
  sent += 1;
  await until('the message', () => asked().length === sent);
  assert.match(asked().at(-1), /^Check the failing build and tell me what broke(?! send)/);
  await close();
  pass('a noise keeps the microphone open, and a last word "send" submits without a pause');

  const before = await app.evaluate(() => globalThis.transcribed.length);
  await open(0.02);
  await sleep(40_000);
  assert.equal(await app.evaluate(() => globalThis.transcribed.length), before);
  assert.equal(await micOpen(), true);
  await say('Still here.');
  await text('Still here.');
  await shot('after-silence');
  await panel.getByRole('button', { name: 'Stop recording' }).click();
  await until('the microphone to close', async () => !(await micOpen()));
  await panel.getByRole('button', { name: 'Voice shortcut' }).click();
  await page.keyboard.press('Control+Alt+Shift+F9');
  await panel.getByRole('button', { name: /Voice shortcut ⌃⌥⇧F9/ }).waitFor();
  await shot('stopped-with-shortcut');
  const shortcut = () =>
    invoke(page, 'assistant-voice:settings').then((value) => value.accelerator);
  assert.equal(await shortcut(), 'Control+Alt+Shift+F9');
  await panel.getByRole('button', { name: /Voice shortcut/ }).click();
  await page.keyboard.press('Backspace');
  await until('the shortcut to clear', async () => (await shortcut()) === null);
  pass('the shortcut shows its keys, and a click changes or clears it');
  pass('40 s of room noise transcribes nothing and keeps listening');
  await close();

  const pairing = remote.call('server.pairingInfo');
  const { connection: machine } = await invoke(page, 'connections:add', {
    label: 'Remote box',
    host: '127.0.0.1',
    port: remote.port,
    fingerprint: pairing.certFingerprint,
    token: pairing.token,
    detectHosts: false,
  });
  await until('the saved machine', async () => {
    const { connections } = await invoke(page, 'connections:list');
    return connections.some((record) => record.id === machine.id);
  });
  await page.goto(`app://workspaces/workspace/${here.workspaceId}?bench=1&agent=${here.agentId}`);
  await shellReady(page);
  await open();
  await say('Before the other machine.');
  await text('Before the other machine.');
  // The first visit: its page still loads while the panel moves.
  await frame.getByText('Remote work', { exact: true }).first().click({ timeout: 60_000 });
  const remotePage = await pageOf(app, machine.id);
  await shellReady(remotePage);
  const remotePanel = remotePage.getByRole('region', { name: 'Talk to agent' });
  await remotePanel.getByText(/Send to:[\s\S]*remote helper/).waitFor({ timeout: 30_000 });
  await remotePanel.getByText('Listening').waitFor({ timeout: 15_000 });
  assert.equal(await remotePanel.locator('textarea').inputValue(), 'Before the other machine.');
  await panel.waitFor({ state: 'detached' });
  assert.equal(await micOpen(), false);
  await shot('moved-to-remote-machine', remotePage);
  await remotePanel.getByRole('button', { name: 'Send', exact: true }).click();
  await until('the remote agent to receive the words', () =>
    userMessages(remote, there.workspaceId, there.agentId).includes('Before the other machine.'),
  );
  // And back, to a page that is already loaded.
  await frame.getByText('Local work', { exact: true }).first().click();
  await panel.getByText(/Send to:[\s\S]*local helper/).waitFor({ timeout: 30_000 });
  await remotePanel.waitFor({ state: 'detached' });
  await close();
  await frame.getByText('Remote work', { exact: true }).first().click();
  pass('the panel moves to another machine and back, with the text and the microphone');
  await until('the remote machine to show', async () => {
    const state = await invoke(remotePage, 'machine-rail:get-state');
    return state.shownId === machine.id;
  });
  await shot('remote-window', remotePage);

  const backendId = await remotePage.evaluate((record) => {
    return globalThis.benchSdk['$features/desktop-views/sdk/platform'].assistantBackendId(record);
  }, machine);
  fs.writeFileSync(
    local.behaviorFile,
    JSON.stringify({
      workspaceApi: [
        {
          report: true,
          // The notice after an approval also starts a turn, which must not ask again.
          whenPrompt: 'Message the open remote agent',
          summary: 'Message the open remote agent',
          code: `return await ws.rpc.call('agent.sendMessage', ${JSON.stringify({
            workspaceId: there.workspaceId,
            agentId: there.agentId,
            content: 'Hello from the local Assistant',
          })}, { backend: ${JSON.stringify(backendId)} });`,
        },
      ],
      response: 'I asked for approval to message the remote agent.',
    }),
  );
  const outcome = await remotePage.evaluate(() => {
    const { store, localAssistantMessageRequested } =
      globalThis.benchSdk['$features/desktop-views/sdk/state'];
    const action = localAssistantMessageRequested({ text: 'Message the open remote agent.' });
    store.dispatch(action);
    return action.promise;
  });
  assert.deepEqual(outcome, { ok: true });
  sent += 1;
  await until('the message from the remote window', () => asked().length === sent);
  await sleep(3_000);
  assert.equal(asked().length, sent);
  assert.equal(
    asked().filter((message) => message.startsWith('Message the open remote agent.')).length,
    1,
  );
  assert.equal((await invoke(page, 'machine-rail:get-state')).selectedId, 'local');
  // The panel closes on this mark, so that no microphone stays on behind another machine.
  assert.equal(
    await remotePage.evaluate(() => document.documentElement.hasAttribute('data-machine-hidden')),
    true,
  );
  await shot('local-assistant');
  pass('a remote window sends once to the local Assistant and shows it');

  await page.getByRole('button', { name: 'Approve' }).first().click({ timeout: 30_000 });
  await until('the remote agent to receive it', () =>
    userMessages(remote, there.workspaceId, there.agentId).some((message) =>
      message.includes('Hello from the local Assistant'),
    ),
  );
  pass('the local Assistant messages the open remote agent, after the user approves');

  const received = () =>
    userMessages(remote, there.workspaceId, there.agentId).filter((message) =>
      message.includes('Hello from the local Assistant'),
    ).length;
  assert.equal(received(), 1);
  await page.getByRole('button', { name: 'View settings' }).click();
  const autoApprove = page.getByRole('menuitemcheckbox', { name: 'Auto-approve agent messages' });
  assert.equal(await autoApprove.getAttribute('aria-checked'), 'false');
  await shot('auto-approve-off');
  await autoApprove.click();
  await until(
    'the switch to turn on',
    async () => (await autoApprove.getAttribute('aria-checked')) === 'true',
  );
  await shot('auto-approve-on');
  await page.keyboard.press('Escape');
  const again = await remotePage.evaluate(() => {
    const { store, localAssistantMessageRequested } =
      globalThis.benchSdk['$features/desktop-views/sdk/state'];
    const action = localAssistantMessageRequested({ text: 'Message the open remote agent again.' });
    store.dispatch(action);
    return action.promise;
  });
  assert.deepEqual(again, { ok: true });
  await until('the remote agent to receive it without a click', () => received() === 2, 45_000);
  await sleep(3_000);
  assert.equal(received(), 2);
  await shot('auto-approved');
  pass('with the switch on, the remote agent gets one message and the user approves nothing');

  fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(results, null, 2));
} catch (error) {
  for (const [index, page] of (app?.context().pages() ?? []).entries())
    await page
      .screenshot({ path: path.join(evidence, `failed-${index}.png`), timeout: 5_000 })
      .catch(() => {});
  throw error;
} finally {
  for (const stop of stops.reverse()) await stop();
  if (!process.env.KEEP) fs.rmSync(root, { recursive: true, force: true });
}
