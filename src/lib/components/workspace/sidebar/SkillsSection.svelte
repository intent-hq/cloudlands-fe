<script lang="ts">
  import { uniqueByKey } from '$lib/utils/unique-by-key';
  import SidebarGroupHeader from './SidebarGroupHeader.svelte';
  import { Button } from '$lib/components/ui/button';
  /**
   * SkillsSection - Displays discovered agent skills in the sidebar
   *
   * Shows skills discovered from project and user directories.
   * Modeled after McpServersSection.svelte (collapsible, hidden when empty).
   */
  import type { SkillInfo } from '$store/renderer/slices/skills/skills-types';
  import { selectSkills } from '$store/renderer/slices/skills/skills-selectors';
  import { loadSkillsRequested } from '$store/renderer/slices/skills/skills-slice';
  import { writable } from 'svelte/store';

  import { slide } from '$lib/motion';
  import { faGlobe, faLayerGroup, faPuzzlePiece } from '@fortawesome/free-solid-svg-icons';
  import DisclosureIcon from '$lib/components/icons/DisclosureIcon.svelte';
  import Fa from 'svelte-fa';
  import { navigateToFile } from '$lib/utils/workspace-navigation';
  import { openWorkspaceFile } from '$store/renderer/slices/workspace-navigation/workspace-navigation-slice';
  import { store as appStore } from '$store/renderer/store';
  import { formatInteger } from '$lib/i18n/format';
  import { m } from '$shared/paraglide/messages.js';

  interface Props {
    workspaceId: string;
    class?: string;
  }

  let { workspaceId, class: className }: Props = $props();

  // Writable store mirrors the prop so the Redux selector re-evaluates when
  // workspaceId changes (selector readables are init-time only).
  // svelte-ignore state_referenced_locally - intentional initial capture; the $effect below syncs later changes
  const workspaceIdStore = writable(workspaceId);
  $effect(() => {
    workspaceIdStore.set(workspaceId);
  });

  // ✅ At component init — selectors use getContext(); dispatch uses the configured app store
  const skills$ = selectSkills(workspaceIdStore);

  // Collapse state - collapsed by default
  let isExpanded = $state(false);

  // Dispatch load request when workspaceId changes
  let lastInitWorkspaceId: string | undefined;
  $effect(() => {
    if (workspaceId && workspaceId !== lastInitWorkspaceId) {
      lastInitWorkspaceId = workspaceId;
      appStore.dispatch(loadSkillsRequested(workspaceId));
    }
  });

  type SkillGroup = 'project' | 'global' | 'provider';

  // Skills a provider syncs into its own folder (Claude's `skills/synced/`)
  // or that intentd ships (`bundled-skills/`) are not ones the user installed.
  const PROVIDER_SKILL_PATH = /[\\/](?:skills[\\/]synced|bundled-skills)[\\/]/;

  function skillGroup(skill: SkillInfo): SkillGroup {
    if (skill.scope === 'project') return 'project';
    return PROVIDER_SKILL_PATH.test(skill.location) ? 'provider' : 'global';
  }

  const groups = $derived.by(() => {
    const byGroup: Record<SkillGroup, SkillInfo[]> = { project: [], global: [], provider: [] };
    for (const skill of $skills$) byGroup[skillGroup(skill)].push(skill);
    for (const list of Object.values(byGroup)) list.sort((a, b) => a.name.localeCompare(b.name));
    return byGroup;
  });
  const showSubgroups = $derived(
    Object.values(groups).filter((list) => list.length > 0).length > 1,
  );
  let expandedSubgroups = $state<Record<'global' | 'provider', boolean>>({
    global: false,
    provider: false,
  });

  function handleSkillClick(skill: SkillInfo) {
    if (!skill.location) return;
    if (skill.scope === 'project') {
      navigateToFile(skill.location);
      return;
    }
    // User-tier skills live outside the workspace, so `file.*` cannot read
    // them; the tab reads the listed skill by name, read-only.
    appStore.dispatch(
      openWorkspaceFile(workspaceId, skill.location, {
        skillName: skill.name,
        filePathIsLiteral: true,
      }),
    );
  }
</script>

{#snippet skillRow(skill: SkillInfo, nested = false)}
  {@const isGlobal = skill.scope !== 'project'}
  <div class="flex min-w-0 items-center rounded-md group">
    <!-- Skill Icon + Name (clickable) -->
    <Button
      variant="ghost"
      type="button"
      size="compact"
      class="h-8 w-full flex items-center gap-2 px-2 flex-1 min-w-0 cursor-pointer text-left"
      onclick={() => handleSkillClick(skill)}
    >
      {#if !nested}
        <div class="size-3.5 rounded flex items-center justify-center shrink-0">
          <Fa
            icon={isGlobal ? faGlobe : faPuzzlePiece}
            size={14}
            class="text-muted-foreground opacity-70"
          />
        </div>
      {/if}
      <div class="flex-1 min-w-0">
        <span class="type-caption font-normal truncate block text-foreground">
          {skill.name}
        </span>
      </div>
    </Button>
  </div>
{/snippet}

{#snippet subgroup(key: 'global' | 'provider', title: string)}
  {#if groups[key].length > 0}
    <div data-skill-group={key}>
      <Button
        variant="ghost"
        type="button"
        size="compact"
        class="h-8 w-full flex items-center gap-2 px-2 min-w-0 text-left"
        aria-expanded={expandedSubgroups[key]}
        onclick={() => (expandedSubgroups[key] = !expandedSubgroups[key])}
      >
        <div class="size-3.5 flex items-center justify-center shrink-0">
          <Fa
            icon={key === 'global' ? faGlobe : faLayerGroup}
            size={14}
            class="text-muted-foreground opacity-70"
          />
        </div>
        <span class="type-caption font-normal truncate flex-1 min-w-0 text-foreground">
          {title}
        </span>
        <span class="shrink-0 type-caption leading-none tabular-nums text-muted-foreground">
          {formatInteger(groups[key].length)}
        </span>
        <DisclosureIcon expanded={expandedSubgroups[key]} />
      </Button>
      {#if expandedSubgroups[key]}
        <div class="pl-5.5" transition:slide={{ axis: 'y', tier: 'moderate' }}>
          {#each uniqueByKey('SkillsSection.groups[key]', groups[key], (skill) => skill.name) as skill (skill.name)}
            {@render skillRow(skill, true)}
          {/each}
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

{#if $skills$.length > 0}
  <div class="mt-2 {className ?? ''}">
    <SidebarGroupHeader
      title={m.workspace_skills_title()}
      meta={formatInteger($skills$.length)}
      expanded={isExpanded}
      onclick={() => (isExpanded = !isExpanded)}
    />

    {#if isExpanded}
      <div class="mt-0.5" transition:slide={{ axis: 'y', tier: 'moderate' }}>
        {#if showSubgroups}
          {#each uniqueByKey('SkillsSection.groups.project', groups.project, (skill) => skill.name) as skill (skill.name)}
            {@render skillRow(skill)}
          {/each}
          {@render subgroup('global', m.workspace_skills_global_title())}
          {@render subgroup('provider', m.workspace_skills_provider_title())}
        {:else}
          {#each uniqueByKey('SkillsSection.allSkills', [...groups.project, ...groups.global, ...groups.provider], (skill) => skill.name) as skill (skill.name)}
            {@render skillRow(skill)}
          {/each}
        {/if}
      </div>
    {/if}
  </div>
{/if}
