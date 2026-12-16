// Scripts launched by `pnpm run` (including `corepack pnpm run`) must spawn nested pnpm
// commands through the pnpm that started them: the bare `pnpm` on PATH can be a different
// version, which refuses to run because it does not match the `packageManager` pin.
// pnpm exposes its own JS entry point as `npm_execpath` to every script it runs. Under
// `pnpm exec`, though, the user agent still says pnpm while `npm_execpath` can be left over
// from an earlier npm (`.../npm/bin/npm-cli.js`), so only an entry whose file name names
// pnpm is reused; anything else falls back to the pnpm on PATH.
//
// Without that entry, the PATH fallback on Windows must go through `cmd.exe` (Node refuses
// to spawn `pnpm.cmd` directly), and `shell: true` joins the arguments into one unquoted
// command line. Each argument is therefore quoted and caret-escaped for cmd.exe first, so
// spaces and metacharacters survive as a single argv entry.
const PNPM_ENTRY_RE = /(?:^|[\\/])[^\\/]*pnpm[^\\/]*\.[cm]?js$/i;
const CMD_META_RE = /([()\][%!^"`<>&|;, *?])/g;
const PNPM_VERIFY_DEPS_ENV_RE = /^pnpm_config_verify_deps_before_run$/i;
const NPM_VERIFY_DEPS_ENV_RE = /^npm_config_verify_deps_before_run$/i;

// pnpm 10 sets `pnpm_config_verify_deps_before_run="false"` in every script's env,
// then in workspaces (`pnpm-workspace.yaml`) assigns that raw string to
// `verifyDepsBeforeRun` without boolean parsing. Because `"false"` is truthy,
// concurrent nested pnpm runs enter `checkDepsStatus` and race on non-atomic
// rewrites of `node_modules/.pnpm-workspace-state-v1.json`. Stripping the
// `pnpm_config_*` override lets pnpm parse `npm_config_verify_deps_before_run`
// as boolean `false` instead.
export function pnpmChildEnv(env = process.env) {
  const next = {};
  for (const [key, value] of Object.entries(env)) {
    if (PNPM_VERIFY_DEPS_ENV_RE.test(key) || NPM_VERIFY_DEPS_ENV_RE.test(key)) {
      continue;
    }
    next[key] = value;
  }
  next.npm_config_verify_deps_before_run = 'false';
  return next;
}

export function quoteForCmd(arg) {
  const value = String(arg)
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, '$1$1');
  return `"${value}"`.replace(CMD_META_RE, '^$1');
}

export function pnpmInvocation(pnpmArgs, options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const entry = env.npm_execpath;
  const launchedByPnpm = (env.npm_config_user_agent ?? '').startsWith('pnpm/');
  if (entry && launchedByPnpm && PNPM_ENTRY_RE.test(entry)) {
    return { executable: execPath, args: [entry, ...pnpmArgs], shell: false };
  }
  if (platform === 'win32') {
    return { executable: 'pnpm', args: pnpmArgs.map(quoteForCmd), shell: true };
  }
  return { executable: 'pnpm', args: [...pnpmArgs], shell: false };
}
