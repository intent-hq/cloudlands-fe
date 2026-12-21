<script lang="ts">
  import {
    cancelHideLinkTooltip,
    formatUrlForDisplay,
    hideLinkTooltip,
    scheduleHideLinkTooltip,
    state as tooltip,
  } from './link-tooltip-state.svelte';
  import { isMacPlatform } from '$lib/utils/shortcuts';
  import Portal from '$lib/components/ui/Portal.svelte';
  import { m } from '$shared/paraglide/messages.js';
  import {
    isExplicitLoopbackAliasUrl,
    parseGitHubIssueOrPrUrl,
    parseLinearIssueUrl,
  } from '$shared/utils/link-helpers';
  import GitHubLinkCard from './GitHubLinkCard.svelte';
  import { crispOut, springIn } from '$lib/motion';

  interface Props {
    onConnectGitHub?: () => void;
    onConnectLinear?: () => void;
  }

  let { onConnectGitHub, onConnectLinear }: Props = $props();

  const isMac = isMacPlatform();
  const modifierKey = isMac ? '⌘' : 'Ctrl';
  const VIEWPORT_MARGIN = 8;

  // Measured so the wider GitHub card clamps to the viewport by its real size
  let tooltipWidth = $state(0);
  let tooltipHeight = $state(0);

  // Flip below the link when the card would not fit above it
  const placeBelow = $derived(
    tooltip.visible && tooltip.y - VIEWPORT_MARGIN - tooltipHeight < VIEWPORT_MARGIN,
  );

  // Position the tooltip above the link, centered horizontally
  // Adjust if it would go off-screen
  const tooltipStyle = $derived.by(() => {
    if (!tooltip.visible) return 'display: none;';
    const half = tooltipWidth / 2;
    const x = Math.max(
      VIEWPORT_MARGIN + half,
      Math.min(tooltip.x, window.innerWidth - VIEWPORT_MARGIN - half),
    );
    // 8px gap above the link (or below it when flipped)
    const y = placeBelow ? tooltip.anchorBottom + VIEWPORT_MARGIN : tooltip.y - VIEWPORT_MARGIN;
    return `left: ${x}px; top: ${y}px;`;
  });

  const displayUrl = $derived(formatUrlForDisplay(tooltip.url));
  const isMailto = $derived(tooltip.url.startsWith('mailto:'));
  // GitHub issue/PR and Linear issue links open the action menu on plain click, not the browser
  const hasLinkActions = $derived(
    parseGitHubIssueOrPrUrl(tooltip.url) !== null || parseLinearIssueUrl(tooltip.url) !== null,
  );
  // Keep the preview card through loading, success, and failure.
  const cardPreview = $derived(tooltip.preview.status !== 'idle' ? tooltip.preview : null);
  const isLinearNotConfigured = $derived(
    cardPreview !== null &&
      cardPreview.status === 'error' &&
      'provider' in cardPreview &&
      cardPreview.provider === 'linear' &&
      cardPreview.reason === 'not-configured',
  );
  const isGitHubNotConfigured = $derived(
    cardPreview !== null &&
      cardPreview.status === 'error' &&
      !('provider' in cardPreview && cardPreview.provider === 'linear') &&
      !('resource' in cardPreview && cardPreview.resource !== undefined) &&
      cardPreview.reason === 'not-configured',
  );
  const isInteractive = $derived(
    (Boolean(onConnectLinear) && isLinearNotConfigured) ||
      (Boolean(onConnectGitHub) && isGitHubNotConfigured),
  );
  function handleConnectGitHub() {
    hideLinkTooltip();
    onConnectGitHub?.();
  }
  function handleConnectLinear() {
    hideLinkTooltip();
    onConnectLinear?.();
  }
  const hintText = $derived(
    isMailto
      ? m.ui_linkTooltip_copyHint_tooltip({ key: modifierKey })
      : hasLinkActions
        ? m.ui_linkTooltip_gitHubActionsHint_tooltip({ key: modifierKey })
        : isExplicitLoopbackAliasUrl(tooltip.url)
          ? m.ui_linkTooltip_openInAppHint_tooltip()
          : m.ui_linkTooltip_inAppHint_tooltip({ key: modifierKey }),
  );
</script>

<Portal layer="tooltip">
  {#if tooltip.visible}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      class="link-tooltip overlay-surface"
      class:link-tooltip--card={cardPreview !== null}
      class:link-tooltip--below={placeBelow}
      class:link-tooltip--interactive={isInteractive}
      data-link-tooltip=""
      style={tooltipStyle}
      role={isInteractive ? undefined : 'tooltip'}
      bind:offsetWidth={tooltipWidth}
      bind:offsetHeight={tooltipHeight}
      onmouseenter={() => {
        if (isInteractive) cancelHideLinkTooltip();
      }}
      onmouseleave={() => {
        if (isInteractive) scheduleHideLinkTooltip();
      }}
      onfocusin={() => {
        if (isInteractive) cancelHideLinkTooltip();
      }}
      onfocusout={(event) => {
        if (isInteractive && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
          scheduleHideLinkTooltip();
        }
      }}
      in:springIn={{ tier: 'fast', y: 4, scale: 0.96 }}
      out:crispOut={{ tier: 'fast' }}
    >
      {#if cardPreview}
        <GitHubLinkCard
          url={tooltip.url}
          preview={cardPreview}
          onConnectGitHub={onConnectGitHub && isGitHubNotConfigured
            ? handleConnectGitHub
            : undefined}
          onConnectLinear={onConnectLinear && isLinearNotConfigured
            ? handleConnectLinear
            : undefined}
        />
      {:else}
        <div class="link-tooltip-url">{displayUrl}</div>
      {/if}
      <div class="link-tooltip-hint">
        {tooltip.copied ? m.ui_linkTooltip_copied_label() : hintText}
      </div>
    </div>
  {/if}
</Portal>

<style>
  :global(.link-tooltip) {
    position: fixed;
    z-index: var(--layer-tooltip);
    transform: translateX(-50%) translateY(-100%);
    pointer-events: none;
    max-width: 400px;
    padding: 6px 10px 4px;
    background: var(--color-popover);
    color: var(--color-popover-foreground);
    font-size: 12px;
    line-height: 1.4;
  }

  :global(.link-tooltip--card) {
    width: min(360px, calc(100vw - 16px));
    max-width: none;
    padding: 8px 10px 5px;
  }

  :global(.link-tooltip--card .link-tooltip-hint) {
    margin-top: 4px;
  }

  :global(.link-tooltip--below) {
    transform: translateX(-50%);
  }

  :global(.link-tooltip--interactive) {
    pointer-events: auto;
  }

  /* Bridge the 8px gap (+1px dark border) without overlapping the hovered link. */
  :global(.link-tooltip--interactive::after) {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    height: 9px;
    top: 100%;
  }

  :global(.link-tooltip--interactive.link-tooltip--below::after) {
    top: auto;
    bottom: 100%;
  }

  /* Inline rendering (sandbox): no fixed positioning or entrance motion. */
  :global(.link-tooltip--static) {
    position: static;
    transform: none;
    animation: none;
  }

  :global(.github-link-card) {
    display: grid;
    gap: 4px;
    min-width: 0;
  }

  :global(.github-link-card-header) {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 11px;
    color: var(--color-muted-foreground);
  }

  :global(.github-link-card-ref) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  :global(.github-link-card-title) {
    font-weight: 500;
    line-height: 1.35;
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }

  :global(.github-link-card-meta),
  :global(.github-link-card-branches),
  :global(.github-link-card-queue) {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    font-size: 11px;
    color: var(--color-muted-foreground);
  }

  :global(.github-link-card-branches) {
    font-family: var(--font-code);
  }

  :global(.github-link-card-skeleton) {
    display: grid;
    gap: 6px;
    padding: 3px 0 4px;
  }

  :global(.link-tooltip-url) {
    font-size: 11px;
    opacity: 0.9;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  :global(.link-tooltip-hint) {
    font-size: 11px;
    opacity: 0.6;
    white-space: nowrap;
  }
  @container style(--motion-reduced: 1) {
    :global(.link-tooltip) {
      animation: none;
    }
  }
</style>
