# Installable Home views (experimental)

Enable **Settings → Labs → Show custom views** in the desktop app. Paste the
public repository URL (https://github.com/OWNER/REPO), review the release
and permissions and confirm. Select the view in **View** and open Home.
Ordinary packages keep the native workspace layout and machine selector.
The official https://github.com/intent-hq/intent-bench package has two entries.
**Bench** selects the host's full cross-machine shell, including the sidebar,
Inbox, Assistant, workspace tabs and voice controls. **Bench Navigator**
opens the sandboxed Home view with optional cross-machine access. Removing the package removes
both entries. The reserved manifest field `desktopShell: "bench"` requires
that exact repository and the ID `intent-bench`. No downloaded code executes
in the native shell. Navigator assets update through GitHub releases, while
the full shell ships with the desktop app. Use a
[bundled view](CREATING_VIEWS.md) for deeper desktop integration.

## Publish a package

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
