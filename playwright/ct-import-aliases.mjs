import { resolve } from 'node:path';

// The single definition of the import aliases the component test bundle
// resolves. playwright-ct.config.ts builds its Vite resolve.alias from these,
// and scripts/verify-changed.mjs walks the same aliases to find which CT specs
// import a changed file, so the two cannot drift. cloudlands-fe#5173 edited the
// icon proxy alias in the config only, and the walk then selected no component
// tests for an edit to fa-proxy.ts that more than 400 specs load. `.mjs`
// because the scripts run under plain `node` (see playwright/ct-spec-pattern.mjs).
//
// Prefix aliases: a specifier beginning with the key (trailing slash included)
// resolves under the value, so the walk's `specifier.slice(key.length)` yields
// the repo-relative fragment to resolve against the value's directory.
export const IMPORT_ALIASES = Object.freeze({
  '$features/': 'src/features/',
  '$lib/': 'src/lib/',
  '$shared/': 'src/shared/',
  '$store/': 'src/store/',
});

// Exact aliases as `[pattern, target, example]`: `pattern` matches the whole
// specifier and `example` is one specifier that matches, which the parity test
// resolves through the walk. The icon compatibility aliases: legacy svelte-fa /
// fontawesome identifiers resolve to the Phosphor-backed catalog and renderer.
export const IMPORT_EXACT_ALIASES = Object.freeze([
  [/^svelte-fa$/, 'src/lib/components/shared/icons/fa-proxy.ts', 'svelte-fa'],
  [
    /^@fortawesome\/(?:fontawesome-common-types|fontawesome-svg-core|free-brands-svg-icons|free-regular-svg-icons|free-solid-svg-icons)$/,
    'src/lib/icons/phosphor-icons.ts',
    '@fortawesome/free-solid-svg-icons',
  ],
]);

// The Vite resolve.alias entries for playwright-ct.config.ts, derived from the
// definitions above so the config cannot diverge from the selection walk. The
// prefix `find` drops the trailing slash so `$lib` matches both `$lib` and
// `$lib/…`; `rootDir` (the package root) makes each replacement absolute.
export function ctViteAliases(rootDir) {
  return [
    ...Object.entries(IMPORT_ALIASES).map(([prefix, dir]) => ({
      find: prefix.slice(0, -1),
      replacement: resolve(rootDir, dir),
    })),
    ...IMPORT_EXACT_ALIASES.map(([find, target]) => ({
      find,
      replacement: resolve(rootDir, target),
    })),
  ];
}
