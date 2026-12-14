# Working on Intent Bench

Bench is an experimental desktop view. In the frontend checkout, start with
[the host guide](../../../docs/CREATING_VIEWS.md) and [frontend instructions](../../../AGENTS.md).
In a standalone clone, open those files in the matching cloudlands-fe checkout.
Run commands below in cloudlands-fe. The host supplies Svelte, aliases, generated
translations, the store and the test runner.

## Ownership

- `BenchShell.svelte` chooses Assistant, Inbox or the workspace. Only the active
  shell should consume navigation. Retained shells share remote polling.
- `FrameBenchSidebar.svelte` runs in the native frame. `BenchNavigation.svelte`
  serves the in-renderer sidebar. Keep workspace actions consistent across both.
  The frame sends actions through the host, even when Settings is open.
- `BenchInbox.svelte` owns previews and triage. Preserve unread status separately
  from requests, failures and mute preferences.
- Keep the Assistant host independent of workspace selection. Address a remote
  workspace by connection and workspace ID and preserve the requested agent.
  Pinned stays first when groups move.

Use the host's `$features/desktop-views/sdk` exports, generated messages and
shared Bench wire types. Add missing APIs in cloudlands-fe. Keep native code,
IPC validation, shared reducers and Default behavior in the host. Check both
repositories for changes when altering a contract.

## Check and publish

```sh
pnpm exec vitest run src/views/intent-bench src/features/bench desktop-views.test
pnpm exec eslint src/views/intent-bench
pnpm run check
```

Exercise native frame changes in Electron. Switch between Default and Bench,
open Settings and return via the sidebar, then restore a window. For remote
changes, cover both a new host and one already open.

Commit inside intent-bench first. Publish with authorization and confirm that
the commit is reachable before publishing the frontend gitlink. A host commit
alone cannot save edits inside this repository.
