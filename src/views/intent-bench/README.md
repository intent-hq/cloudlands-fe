# Intent Bench

This desktop view compiles inside cloudlands-fe at `src/views/intent-bench`.
The host supplies Svelte, dependencies, translations and the renderer SDK at
`$features/desktop-views/sdk`. Production view files import host APIs only
through that directory, the shared Bench wire types and generated Paraglide translations. Integration tests may mock the underlying host modules.

BenchShell is the home and workspace surface. FrameBenchSidebar runs in the
native frame. BenchVoice and BenchAgentNavigation provide the voice and tab
controls. Keep these entry points separate so the frame avoids loading chat.

From the frontend root, run `pnpm exec vitest run src/views/intent-bench`.
This directory contains the trusted host source imported from
intent-hq/intent-bench at c693e30. Review and ship changes to this copy
through the desktop release process. See [Installable views](../../../docs/INSTALLABLE_VIEWS.md)
for the package registration and sandboxed Navigator.
