# Create a desktop view

A view chooses the home screen and workspace layout for one desktop window.
For a downloadable Home view see [Installable views](INSTALLABLE_VIEWS.md).
The following instructions cover bundled views registered at build time. A Git submodule supplies source
files at a pinned commit. Adding a repository alone does not register a view.

## Start with a home screen

Run these steps from the cloudlands-fe root. The [Quick Actions example](examples/quick-actions/QuickActionsHome.svelte)
provides a localized Settings button and leaves workspace rendering to Default.
It is intentionally absent from the shipping menu. Run its component test
before copying it with `pnpm exec vitest run docs/examples/quick-actions`.

```sh
mkdir -p src/views/quick-actions
cp docs/examples/quick-actions/QuickActionsHome.svelte src/views/quick-actions/
```

1. In [desktop-view-id.ts](../src/shared/desktop-view-id.ts), add
   `quickActions: 'quick-actions'` to `desktopViewIds`. Keep this module free of
   renderer and translation imports because preload consumes it. Choose a stable
   unique ID. Avoid `default`, and `restore`.
2. In [desktop-views.ts](../src/shared/desktop-views.ts), extend
   `ViewDefinition.shell` with `| 'quick-actions'`. Append this object to
   `definitions`. Keep Default first because it handles unknown IDs.

```ts
{
  id: desktopViewIds.quickActions,
  label: () => m.lib_commandPalette_quickActions_ariaLabel(),
  custom: true,
  shell: 'quick-actions',
  sidebar: 'machine',
  persistenceKey: 'quick-actions',
  adjacentTools: false,
},
```

3. In [renderer-views.ts](../src/features/desktop-views/renderer-views.ts),
   add the import at the top and the entry inside `shells`.

```ts
import QuickActionsHome from '../../views/quick-actions/QuickActionsHome.svelte';
```

```ts
'quick-actions': { Home: QuickActionsHome, Workspace: null },
```

Restart Electron. Enable **Settings → Labs → Show custom views**, select
**View → Quick actions**, then open Home. The Settings button should open
Settings. Open a workspace and confirm the standard layout still works.
Switch back to Default in the same window. A renderer hot reload alone
cannot update Electron's menu.

## Decide what the view owns

| Decision  | Implementation                                                                                                                                                                                                                                                                                                                                                   |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home      | The app renders `Home` without props. Reuse an existing shell when its behavior fits.                                                                                                                                                                                                                                                                            |
| Workspace | `Workspace: null` keeps the standard layout. A custom wrapper receives `workspaceId`, `active`, `loading`, a bindable `showingWorkspace` and the `children` snippet from [WorkspaceSurface](../src/routes/%28app%29/workspace/%5Bid%5D/WorkspaceSurface.svelte). Render the snippet to keep the host's panels. Set `showingWorkspace` false while covering them. |
| Sidebar   | `machine` uses the standard machine rail. A different native sidebar requires a frame implementation, typed snapshots, validated actions and main-process routing.                                                                                                                                                                                               |
| Layout    | Give each independent layout a stable `persistenceKey`. Inspect `adjacentTools` before changing how tools open. Keep workspace data shared across views.                                                                                                                                                                                                         |
| Menus     | The View and Startup view menus enumerate the registry. Optional `commands` provide localized `toggle` and `open` callbacks for the palette.                                                                                                                                                                                                                     |
| Assistant | Set optional `assistantContext` to a short description of what the user can see. Keep instructions about the UI separate from permissions.                                                                                                                                                                                                                       |

Use [useDesktopView](../src/features/desktop-views/context.ts) inside component
initialization and read the returned function reactively. A retained workspace
can be mounted while inactive. Gate subscriptions, keyboard shortcuts and
navigation on `active` and return cleanup functions from effects. Keep handlers
for navigation from Settings reachable even when the home shell is unmounted.

Use `routeForView` and `viewFromRoute` for navigation and session restore.
New IDs use `desktopView`.
Preserve agent IDs, other query parameters and fragments when switching.

## Use shared renderer components

The example uses `Button` from `$lib/components/ui/button` and
`navigateToSettings` from `$lib/utils/workspace-navigation`. Use the host's
navigation helpers and store actions. Read the current connection alongside
the workspace ID and handle failures.

Use generated Paraglide messages. Add new labels to all supported locales.
Keep daemon access, credentials and privileged IPC in the host. Document new
user workflows in the applicable Assistant app guide section and identify Labs status.

## Put a view in its own repository

The example above starts as a local directory. For a submodule, commit its
contents in a separate repository and publish the exact commit first. Start
with an empty destination in the host. Preserve any local edits before moving
the prototype. Substitute the approved URL and full commit ID below.

```sh
git submodule add "$VIEW_REPO_URL" src/views/quick-actions
git -C src/views/quick-actions checkout --detach "$VIEW_COMMIT"
git add .gitmodules src/views/quick-actions
```

Commit the host registration and gitlink together. For subsequent updates,
review the child diff and advance only its gitlink in the host. Check that
developers and CI can read the child repository before publishing the host
change. Static imports require the source even with Labs off. Test in a fresh
checkout with the same access CI will have.

```sh
git submodule update --init --recursive
git submodule status
pnpm install --frozen-lockfile
pnpm run check
pnpm exec vitest run desktop-views.test native-menu-model.test desktop-startup.test frame-sessions.test
```

Add tests for the new shell and commands. Run the desktop build to exercise
main and preload. Check Labs off, two windows with different views, restart
and restore, Settings navigation, and switching back to Default. Confirm a
workspace deep link still opens the requested conversation. Record what you
tested and distinguish local commits from published pins.

### Experimental Bench on Intent Web

After `pnpm build:web`, download `intent-view.zip` from a [trusted Bench release](https://github.com/intent-hq/intent-bench/releases). Inspect the release before deploying it. It runs with the privileges of the web app.

```sh
node scripts/install-web-bench.mjs /path/to/intent-view.zip dist/web
```

Serve the resulting directory together, including the new script at the site root. In Settings → Advanced → Labs, enable Bench, save your work and reload. Disable it and reload to return to Default. Approval is local to this browser origin and code digest. Redeploy after rebuilding the site or updating Bench. A fresh web build omits Bench by default. Web uses the in-page sidebar and the browser's available connections and capabilities. Native window controls and desktop update checks remain desktop-only.

For a browser-local install, open Settings → Advanced → Labs. Paste `https://github.com/intent-hq/intent-bench` or choose a trusted `intent-view.zip`. Review the source, version and code digest before granting full access. A ZIP stays in the browser. Its filename and manifest do not verify its publisher. Save work and reload after installing, disabling or removing a shell. Imports take precedence over the site build. The intent-web server retrieves the latest public GitHub release by repository name. Official Bench downloads are cached for five minutes. Use Check for updates on a repository to review new code. Changed code requires approval. Static hosts can use ZIP import without that endpoint. Use HTTPS or localhost for Web Crypto.

### Multiple experimental shells

Give each full-access package a unique manifest id and name. Use `desktopShell: "custom"`, `shellApi: 1`, `sdkVersion: 1`, and `permissions: []` with the same shell factory exports as Bench. The empty list applies to sandbox permissions. Approved shells run with full app access. The Bench identity and layout identifier remain reserved.

Install each repository separately in Labs. Choose a view from the desktop View menu. In Intent Web, enter a public GitHub repository URL and review the release inline, or import a ZIP. No pop-up is needed. Select a view in Labs and reload after saving work. Installations stay in this browser profile. Updating a package uses the same id.
