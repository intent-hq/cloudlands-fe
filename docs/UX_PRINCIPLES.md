# UX principles

## 1. Earn the pixel

Every label, dot, tooltip, sentence, border and button must tell the user something new. When
unsure, leave it out. One entry point per function, placed where it acts.

- ✗ Each row says "Saved item" under its name; the selected row adds a "Selected" badge.
  ✓ Show the name only; the highlight already shows selection.
- ✗ An "Export" button in a panel header that already has Export in its "…" menu.
  ✓ Keep one entry point. If it is hard to find, move it; do not copy it.

Check: _Would anyone notice if this were gone? Does it exist elsewhere?_

## 2. Quiet when normal

Normal state is silent. Problems get one clear signal.

- ✗ Every device shows a green dot and "Connected and healthy".
  ✓ Nothing for healthy devices; one warning icon with the reason in a tooltip.
- ✗ An idle sync indicator: "Sync runs when changes are detected."
  ✓ Silent when idle; one word when it matters ("Syncing", "Failed").

Check: _Is the app talking while nothing is wrong?_

## 3. Things stay put

Show a surface once it is first needed, then keep it. Never remove navigation because of state
the user did not change. Show empty or dimmed states instead. Only the user removes things.
In-content controls ("Show more", a stop button) are exempt. Transient UI never pushes content.

- ✗ A "Downloads" tab that vanishes when the list is empty, shifting the other tabs.
  ✓ Keep the tab after the first download; show an empty state.
- ✗ An "Offline" banner that pushes the page down.
  ✓ Float it over content or use reserved space.

Check: _Did something move or vanish that the user did not move?_

## 4. Don't stand between the user and the obvious

The common action is one click. Choices are available, not imposed. The user can always turn a
thing off.

- ✗ Clicking a file opens a menu of ways to open it.
  ✓ Click opens it; choices go on right-click, modifier-click and "…".
- ✗ "Turn off" is disabled because something depends on the feature.
  ✓ Allow it; handle the dependents and report what changed.

Check: _Did I add a step to the most common thing?_

## 5. Looks like it was always there

Use the same components, spacing, hover, focus, menus and words as the neighbors. Check how
established tools solve it before inventing a pattern. Use the team's names everywhere:
workspaces, assistant, PR, Machines (Hosts and Runners).

- ✗ A dropdown with its own row height, hover and radius.
  ✓ Use the shared menu; extend the shared one if needed.
- ✗ One screen says "Project" where the app says "Workspace".
  ✓ Use the existing name; rename only on purpose, everywhere at once.
- ✗ "Update the CLI on the daemon host", "this backend", "this computer".
  ✓ "Update it on the host", "this host", "this machine".

Machine words:

- **Machine**: any computer that runs Intent. Use it when the role does not matter
  ("This machine", "Can't reach {machine}", "Settings → Machines").
- **Host**: a machine in its role as the Intent you are connected to. It owns workspaces
  and agents ("Switch host", "Update Intent on the host").
- **Runner**: a machine in its role as a place where a host runs extra agents.
- Never say "backend", "daemon", "intentd" or "computer" for a machine in user-facing
  copy. Keep `intentd` only in shell commands the user types.

Check: _Could a user tell which part is new? Would the team call it this?_

## 6. New things start small

New features start in Labs, "…" or an Appearance option, and earn their way to core surfaces.
Once tested and better, they become the default.

- ✗ A usage meter added as a labeled button in the input bar for everyone.
  ✓ Put it in "…"; an Appearance option (off by default) can show it in the input bar.
- ✗ A proven faster search left behind a "Try new search" switch for months.
  ✓ Make it the default; keep a switch only to go back.

Check: _Does this deserve to be the first thing every user sees? If proven, why is it off?_

## 7. One app on every platform

Desktop, iPad, iPhone and Android share states, labels, concepts and navigation placement. Ship
on every platform in one change, or log the gap.

- ✗ Desktop shows "Waiting for approval"; the phone shows "Running" with no way to approve.
  ✓ Same state and action everywhere, or log the gap in the PR.
- ✗ Settings sits in the sidebar on desktop, a profile menu on iPad, a tab on iPhone.
  ✓ Same place on each platform, adapted to screen size.

Check: _On another device, is it the same thing in the same place?_
