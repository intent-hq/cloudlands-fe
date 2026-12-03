<script module lang="ts">
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const preview = definePreview({
    id: 'intent-app-launcher',
    title: 'Intent apps launcher',
    defaultState: 'few',
    states: {
      empty: { props: { scene: 'empty' } },
      few: { props: { scene: 'few' } },
      many: { props: { scene: 'many' } },
      'no-match': { props: { scene: 'no-match' } },
      'open-app': { props: { scene: 'open-app' } },
      launching: { props: { scene: 'launching' } },
    },
  });
</script>

<script lang="ts">
  /** The launcher beside a sidebar rail, as the Apps button opens it. */
  import SquaresFourIcon from 'phosphor-svelte/lib/SquaresFourIcon';
  import { untrack } from 'svelte';
  import { Button } from '$lib/components/ui/button';
  import * as Popover from '$lib/components/ui/popover';
  import { m } from '$shared/paraglide/messages.js';
  import type { IntentApp } from '$shared/intent-apps/intent-apps-types';
  import { privilegedAppFixture } from '../intent-apps-fixtures';
  import IntentAppLauncherPanel from './IntentAppLauncherPanel.svelte';

  type Scene = 'empty' | 'few' | 'many' | 'no-match' | 'open-app' | 'launching';
  let { scene }: { scene: Scene } = $props();

  // i18n-ignore-start (preview fixture app names)
  const NAMES = [
    'Pomodoro Timer',
    'Reading List',
    'Standup Notes',
    'Repo Tools',
    'Weather',
    'Kanban',
    'Habit Tracker',
    'Color Picker',
    'Release Notes',
    'Flashcards',
    'Budget',
    'Meeting Timer',
    'Diagram Studio',
    'Log Viewer',
    'Snippets',
    'Calendar Sync',
  ];
  // i18n-ignore-end
  const COLORS = ['#e0565b', '#3f8cff', '#2fb67c', '#f2a93b', '#8b5cf6', '#14b8a6'];

  function iconFor(index: number): string {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" fill="${COLORS[index % COLORS.length]}"/><circle cx="18" cy="18" r="8" fill="white" fill-opacity="0.85"/></svg>`;
    return `data:image/svg+xml;base64,${btoa(svg)}`;
  }

  function app(name: string, index: number): IntentApp {
    const base = privilegedAppFixture();
    return {
      ...base,
      id: name.toLowerCase().replace(/\s+/g, '-'),
      name,
      bundleHash: `sha256:${index}`,
      icon: index % 3 === 2 ? null : 'icon.svg',
      approval: { ...base.approval, status: 'approved', bundleHash: `sha256:${index}` },
    };
  }

  const count = untrack(() => (scene === 'empty' ? 0 : scene === 'many' ? NAMES.length : 5));
  const apps = NAMES.slice(0, count).map(app);
  const icons = Object.fromEntries(
    apps.map((entry, index) => [
      `${entry.id}@${entry.bundleHash}`,
      entry.icon ? iconFor(index) : null,
    ]),
  );
  const openAppIds = untrack(() =>
    scene === 'open-app' ? ['pomodoro-timer', 'standup-notes'] : [],
  );
  const initialQuery = untrack(() => (scene === 'no-match' ? 'spreadsheet' : ''));
</script>

<div class="flex h-120 bg-background p-4" data-intent-app-launcher-preview>
  <div class="flex w-12 flex-col items-center justify-end rounded-l-xl bg-sidebar pb-3">
    <Button
      variant="ghost"
      size="icon"
      iconOnly
      active
      aria-label={m.intentApps_launcher_button_label()}
    >
      <SquaresFourIcon size={16} weight="regular" aria-hidden="true" />
    </Button>
  </div>
  <div class="flex flex-1 items-end pl-2">
    <Popover.Root open>
      <Popover.Content staticPosition class="w-80 max-w-full p-0">
        <IntentAppLauncherPanel
          {apps}
          {icons}
          {openAppIds}
          launchingAppId={scene === 'launching' ? 'reading-list' : null}
          {initialQuery}
          onOpen={() => {}}
          onStop={() => {}}
          onOpenSettings={() => {}}
        />
      </Popover.Content>
    </Popover.Root>
  </div>
</div>
