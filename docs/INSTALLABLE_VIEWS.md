# Installable Home views (experimental)

Enable **Settings → Labs → Show custom views** in the desktop app. Paste the
public repository URL (https://github.com/OWNER/REPO), review the release
and permissions and confirm. Select the view in **View** and open Home.
Ordinary packages keep the native workspace layout and machine selector.
The official https://github.com/intent-hq/intent-bench package installs one
**Bench** entry. Its ZIP contains only `intent-view.json`, `shell.js` and
`shell.css`. The manifest declares `id: "intent-bench"`, `desktopShell: "bench"`,
`shellApi: 1` and an empty sandbox permissions list. This experimental
privilege is restricted to that repository. Approval grants full renderer
access, including accounts, files and connected machines. The host asks
again on manual update if the code or styles changed. Automatic updates
cannot approve changed shell bytes.

Intent mounts the compiled components in its existing app and frame using
the shared Svelte runtime. The frame gets a smaller SDK. The package owns
the UI and styles. Removing it restores Default. After replacing or removing an active shell,
save your work and restart Intent to fully unload the previous code.

## Link from a README

Replace `owner/repo` with the public GitHub repository that publishes the release.

```md
[Install in Intent](intent://install-view?repo=owner/repo)
```

The link opens Advanced → Labs in Intent Desktop. If Show custom views is off,
enable it to preview the release. The user must explicitly approve installation.
Include the URL as plain text for readers that strip custom schemes. For a known
Intent Web host, use an HTTPS link to
`/settings?tab=advanced&installView=owner%2Frepo#web-view-import` on that host.

## Publish a sandboxed Home package

Attach a single asset named `intent-view.zip` to the latest stable GitHub
release. Put these three files at the archive root, without directories or
build dependencies. GitHub's automatic source archive is unsuitable.

- `intent-view.json` declares the persistent ID, display name, increasing
  numeric version, SDK and requested permissions.
- `view.js` is a self-contained classic browser script.
- `view.css` styles the isolated document.

```json
{
  "id": "example-navigator",
  "name": "Example Navigator",
  "version": "1.0.0",
  "sdkVersion": 1,
  "permissions": ["workspaces.read", "workspaces.open"]
}
```

Use the SDK injected into the sandbox. Render workspace data as text.
The list defaults to the current machine. Add `workspaces.remote` alongside
`workspaces.read` to include other saved machines. Remote entries have a
`host` label and an opaque ID scoped to this frame. Listen for the
`intent-workspaces-changed` window event and request a fresh list.
Opening any row requires `workspaces.open` and host confirmation. Provide a refresh button
because the initial list may still be loading. Opening requires host confirmation.

```js
const app = document.getElementById('app');
async function refresh() {
  const rows = await window.intentView.listWorkspaces();
  app.replaceChildren();
  for (const row of rows) {
    const button = document.createElement('button');
    button.textContent = row.title;
    button.onclick = () => window.intentView.openWorkspace(row.id).catch(showError);
    app.append(button);
  }
}
function showError(error) {
  app.textContent = error.message;
}
const reload = document.createElement('button');
reload.textContent = 'Refresh';
reload.onclick = () => refresh().catch(showError);
app.before(reload);
reload.click();
```

Only install from publishers you trust. Releases contain executable JavaScript.
Enabling automatic updates trusts future releases from that repository.
Intent checks periodically while custom views are enabled. A newer package
must keep the ID and cannot add permissions. Failed downloads or validation
leave the installed copy intact. Restore the previous version in Labs to
pause automatic updates after a bad release. Choose permissions before installation or toggle them later in Labs. Cross-machine access starts off. Revocation reloads the frame and
survives restarts, updates and rollback. For a release requesting more access,
preview the same repository again and approve the new release. Existing
disabled permissions stay disabled.

## Local development

Build the release archive and choose **Install from local directory** in Labs.
Select the folder containing `intent-view.zip`. Remove an existing installation
with the same ID from a different source first. Development views follow local
rebuilds, including same-version changes, instead of checking GitHub. Sandbox
permissions start off. Enable them in Labs. Invalid builds keep the previous
version. Select the folder again to review expanded permissions.
Only trust private build folders. Anyone who can write to an approved Bench
folder can run code with full app access. Restart Intent after removal to unload
any remaining callbacks.
