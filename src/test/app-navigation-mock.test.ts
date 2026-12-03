// Reads SvelteKit's navigation source; the mock's export list must follow an upgrade.
// @verify-changed-triggers: package.json, pnpm-lock.yaml, src/__mocks__/$app/navigation.ts
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as navigation from '$app/navigation';

// vitest.config.ts aliases `$app` to src/__mocks__/$app. Tests spread this shared mock
// (intent/no-hand-rolled-navigation-mock), so it must cover every helper a component
// can import, or adopting one breaks unrelated tests again (cloudlands-fe#5234).
function sveltekitNavigationExports() {
  const kit = fs.realpathSync(path.join(process.cwd(), 'node_modules/@sveltejs/kit'));
  const source = fs.readFileSync(path.join(kit, 'src/runtime/app/navigation.js'), 'utf8');
  const list = /export\s*\{([^}]*)\}/.exec(source)?.[1] ?? '';
  return list
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
    .sort();
}

describe('shared $app/navigation mock', () => {
  it('exports every helper SvelteKit exports', () => {
    const expected = sveltekitNavigationExports();
    expect(expected).toContain('goto');
    expect(Object.keys(navigation).sort()).toEqual(expected);
  });
});
