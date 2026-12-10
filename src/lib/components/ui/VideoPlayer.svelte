<!-- @catalog-exempt: unified media player composed from catalogued Button and Menu; previewed in video-media.preview.svelte -->

<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import CornersInIcon from 'phosphor-svelte/lib/CornersInIcon';
  import CornersOutIcon from 'phosphor-svelte/lib/CornersOutIcon';
  import PauseIcon from 'phosphor-svelte/lib/PauseIcon';
  import PictureInPictureIcon from 'phosphor-svelte/lib/PictureInPictureIcon';
  import PlayIcon from 'phosphor-svelte/lib/PlayIcon';
  import SpeakerHighIcon from 'phosphor-svelte/lib/SpeakerHighIcon';
  import SpeakerLowIcon from 'phosphor-svelte/lib/SpeakerLowIcon';
  import SpeakerSlashIcon from 'phosphor-svelte/lib/SpeakerSlashIcon';
  import { Button } from '$lib/components/ui/button';
  import * as Menu from '$lib/components/ui/menu';
  import { formatNumber } from '$lib/i18n/format';
  import { cn } from '$lib/utils.js';
  import { pushEscapeLayer } from '$lib/utils/escapeLayers';
  import { isTextEntryTarget } from '$lib/utils/text-entry';
  import { m } from '$shared/paraglide/messages.js';
  import { store as appStore } from '$store/renderer/store';
  import { selectVideoPreview } from '$store/renderer/slices/video-preview/video-preview-selectors';
  import {
    videoPreviewReleased,
    videoPreviewRequested,
  } from '$store/renderer/slices/video-preview/video-preview-slice';

  const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

  interface Props {
    src: string;
    name: string;
    poster?: string;
    videoTestId?: string;
    enableCodecRecovery?: boolean;
    /** `replace` swaps the video out on unrecoverable failure; `inline` keeps the frame and adds a status line. */
    errorMode?: 'replace' | 'inline';
    allowDownload?: boolean;
    downloading?: boolean;
    onDownload?: () => void;
    onContextMenu?: (event: MouseEvent) => void;
    menuContentClass?: string;
    wrapperClass?: string;
    containerClass?: string;
    videoClass?: string;
  }

  let {
    src,
    name,
    poster,
    videoTestId,
    enableCodecRecovery = true,
    errorMode = 'inline',
    allowDownload = false,
    downloading = false,
    onDownload,
    onContextMenu,
    menuContentClass,
    wrapperClass,
    containerClass,
    videoClass,
  }: Props = $props();

  const viewId = crypto.randomUUID();
  const emptyPreview = {
    subscribe(run: (value: undefined) => void) {
      run(undefined);
      return () => {};
    },
  };
  let preview: ReturnType<typeof selectVideoPreview> | typeof emptyPreview = emptyPreview;
  if (untrack(() => enableCodecRecovery)) {
    try {
      preview = selectVideoPreview(viewId);
    } catch {
      preview = emptyPreview;
    }
  }
  const hasPreviewStore = preview !== emptyPreview;

  let containerEl = $state<HTMLDivElement | null>(null);
  let videoEl = $state<HTMLVideoElement | null>(null);
  let scrubTrackEl = $state<HTMLDivElement | null>(null);
  let volumeTrackEl = $state<HTMLDivElement | null>(null);

  let error = $state<'network' | 'unsupported' | null>(null);
  let attemptedRecovery = false;
  let disposed = false;

  let paused = $state(true);
  let ended = $state(false);
  let currentTime = $state(0);
  let duration = $state(0);
  let bufferedEnd = $state(0);
  let volume = $state(1);
  let muted = $state(false);
  let playbackRate = $state(1);
  let isFullscreen = $state(false);
  let isPip = $state(false);
  let speedMenuOpen = $state(false);

  let hovered = $state(false);
  let focusedWithin = $state(false);
  let scrubbing = $state(false);
  let volumeDragging = $state(false);
  let hoverScrubTime = $state<number | null>(null);
  let hoverScrubPercent = $state(0);
  let resumeAfterScrub = false;
  let lastNonZeroVolume = 1;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let recentlyActive = $state(true);

  const preparing = $derived(enableCodecRecovery && $preview?.status === 'loading');
  const shownError = $derived(error ?? (enableCodecRecovery ? $preview?.error : undefined));
  const resolvedSrc = $derived(enableCodecRecovery ? ($preview?.url ?? src) : src);
  const effectiveVolume = $derived(muted ? 0 : volume);
  const progressPercent = $derived(
    duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0,
  );
  const bufferedPercent = $derived(
    duration > 0 ? Math.min(100, Math.max(0, (bufferedEnd / duration) * 100)) : 0,
  );
  const controlsVisible = $derived(
    paused ||
      ended ||
      hovered ||
      focusedWithin ||
      scrubbing ||
      volumeDragging ||
      speedMenuOpen ||
      recentlyActive,
  );
  const canUsePip = $derived(
    typeof document !== 'undefined' &&
      Boolean(
        (document as Document & { pictureInPictureEnabled?: boolean }).pictureInPictureEnabled,
      ),
  );

  function formatTimecode(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const whole = Math.floor(seconds);
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const secs = whole % 60;
    const paddedSecs = String(secs).padStart(2, '0');
    if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${paddedSecs}`;
    return `${minutes}:${paddedSecs}`;
  }

  function formatRate(rate: number): string {
    return `${formatNumber(rate)}×`; // i18n-ignore (numeric playback multiplier)
  }

  function bumpActivity() {
    recentlyActive = true;
    if (idleTimer !== null) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      recentlyActive = false;
      idleTimer = null;
    }, 2200);
  }

  function clearIdleTimer() {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  function resetForSource() {
    error = null;
    attemptedRecovery = false;
    paused = true;
    ended = false;
    currentTime = 0;
    duration = 0;
    bufferedEnd = 0;
    hoverScrubTime = null;
    recentlyActive = true;
    if (enableCodecRecovery && hasPreviewStore) {
      appStore.dispatch(videoPreviewReleased(viewId));
    }
  }

  let previousSrc = untrack(() => src);
  $effect(() => {
    const nextSrc = src;
    if (nextSrc !== previousSrc) {
      previousSrc = nextSrc;
      resetForSource();
    }
  });

  $effect(() => {
    if (!speedMenuOpen) return;
    return pushEscapeLayer(() => {
      speedMenuOpen = false;
    });
  });

  $effect(() => {
    const el = videoEl;
    if (!el) return;
    const onEnterPip = () => {
      isPip = true;
    };
    const onLeavePip = () => {
      isPip = false;
    };
    el.addEventListener('enterpictureinpicture', onEnterPip);
    el.addEventListener('leavepictureinpicture', onLeavePip);
    return () => {
      el.removeEventListener('enterpictureinpicture', onEnterPip);
      el.removeEventListener('leavepictureinpicture', onLeavePip);
    };
  });

  onDestroy(() => {
    disposed = true;
    clearIdleTimer();
    if (enableCodecRecovery && hasPreviewStore) {
      appStore.dispatch(videoPreviewReleased(viewId));
    }
  });

  function recoverCodec() {
    if (disposed || preparing) return;
    if (!enableCodecRecovery || !hasPreviewStore) {
      error = 'unsupported';
      return;
    }
    const url = src.startsWith('workspace-file://') ? new URL(src) : null;
    if (attemptedRecovery || !url || !url.pathname.toLowerCase().endsWith('.mp4')) {
      error = 'unsupported';
      return;
    }
    attemptedRecovery = true;
    url.searchParams.set('preview', 'h264');
    appStore.dispatch(videoPreviewRequested(viewId, url.hostname, url.toString()));
  }

  function handleVideoError(event: Event) {
    if (disposed) return;
    const code = (event.currentTarget as HTMLVideoElement).error?.code;
    if (code === 2) error = 'network';
    else if (code !== 1) recoverCodec();
  }

  function syncBuffered() {
    const el = videoEl;
    if (!el || el.buffered.length === 0) {
      bufferedEnd = 0;
      return;
    }
    try {
      bufferedEnd = el.buffered.end(el.buffered.length - 1);
    } catch {
      bufferedEnd = 0;
    }
  }

  function handleLoadedMetadata(event: Event) {
    const el = event.currentTarget as HTMLVideoElement;
    if (Number.isFinite(el.duration) && el.duration > 0) duration = el.duration;
    volume = el.volume;
    muted = el.muted;
    el.playbackRate = playbackRate;
    syncBuffered();
    // Chromium can discard an unsupported video track and load only AAC audio.
    if (el.videoWidth === 0 && enableCodecRecovery && src.startsWith('workspace-file://')) {
      recoverCodec();
    }
  }

  function togglePlay() {
    const el = videoEl;
    if (!el || shownError || preparing) return;
    bumpActivity();
    if (el.paused || el.ended) {
      void el.play()?.catch(() => {});
    } else {
      el.pause();
    }
  }

  function seekTo(seconds: number) {
    const el = videoEl;
    if (!el || !Number.isFinite(duration) || duration <= 0) return;
    const clamped = Math.min(duration, Math.max(0, seconds));
    el.currentTime = clamped;
    currentTime = clamped;
    if (clamped < duration) ended = false;
    bumpActivity();
  }

  function seekBy(deltaSeconds: number) {
    seekTo(currentTime + deltaSeconds);
  }

  function setVolumeLevel(next: number) {
    const el = videoEl;
    const clamped = Math.min(1, Math.max(0, next));
    volume = clamped;
    if (clamped > 0) {
      lastNonZeroVolume = clamped;
      muted = false;
    } else {
      muted = true;
    }
    if (el) {
      el.volume = clamped;
      el.muted = muted;
    }
    bumpActivity();
  }

  function toggleMute() {
    const el = videoEl;
    if (!el) return;
    if (muted || volume === 0) {
      const restored = lastNonZeroVolume > 0 ? lastNonZeroVolume : 1;
      muted = false;
      volume = restored;
      el.muted = false;
      el.volume = restored;
    } else {
      lastNonZeroVolume = volume;
      muted = true;
      el.muted = true;
    }
    bumpActivity();
  }

  function setPlaybackSpeed(rateValue: string) {
    const parsed = Number(rateValue);
    if (!Number.isFinite(parsed) || parsed <= 0) return;
    playbackRate = parsed;
    if (videoEl) videoEl.playbackRate = parsed;
    speedMenuOpen = false;
    bumpActivity();
  }

  async function toggleFullscreen() {
    const target = containerEl ?? videoEl;
    if (!target || typeof document === 'undefined') return;
    bumpActivity();
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (target.requestFullscreen) {
        await target.requestFullscreen();
      }
    } catch {
      // Fullscreen may be unavailable in test environments or restricted frames.
    }
  }

  async function togglePip() {
    const el = videoEl as
      | (HTMLVideoElement & {
          requestPictureInPicture?: () => Promise<unknown>;
        })
      | null;
    const doc = document as Document & {
      pictureInPictureElement?: Element | null;
      exitPictureInPicture?: () => Promise<void>;
    };
    if (!el || !canUsePip) return;
    bumpActivity();
    try {
      if (doc.pictureInPictureElement === el) {
        await doc.exitPictureInPicture?.();
      } else {
        await el.requestPictureInPicture?.();
      }
    } catch {
      // PiP can be rejected when metadata is not yet loaded or unsupported.
    }
  }

  function ratioFromPointer(event: PointerEvent, element: HTMLElement): number {
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  }

  function handleScrubPointerDown(event: PointerEvent) {
    if (event.button !== 0 || !scrubTrackEl || duration <= 0) return;
    event.preventDefault();
    event.stopPropagation();
    scrubTrackEl.setPointerCapture(event.pointerId);
    scrubbing = true;
    resumeAfterScrub = Boolean(videoEl && !videoEl.paused);
    videoEl?.pause();
    const ratio = ratioFromPointer(event, scrubTrackEl);
    hoverScrubPercent = ratio * 100;
    hoverScrubTime = ratio * duration;
    seekTo(ratio * duration);
  }

  function handleScrubPointerMove(event: PointerEvent) {
    if (!scrubTrackEl || duration <= 0) return;
    const ratio = ratioFromPointer(event, scrubTrackEl);
    hoverScrubPercent = ratio * 100;
    hoverScrubTime = ratio * duration;
    if (scrubbing) seekTo(ratio * duration);
  }

  function handleScrubPointerEnd(event: PointerEvent) {
    if (!scrubbing) return;
    if (scrubTrackEl?.hasPointerCapture(event.pointerId)) {
      scrubTrackEl.releasePointerCapture(event.pointerId);
    }
    scrubbing = false;
    if (resumeAfterScrub) {
      resumeAfterScrub = false;
      void videoEl?.play()?.catch(() => {});
    }
  }

  function handleScrubKeydown(event: KeyboardEvent) {
    if (duration <= 0) return;
    const step = event.shiftKey ? 15 : 5;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(-step);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(step);
    } else if (event.key === 'PageDown') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(-15);
    } else if (event.key === 'PageUp') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(15);
    } else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      seekTo(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      seekTo(duration);
    }
  }

  function handleVolumePointerDown(event: PointerEvent) {
    if (event.button !== 0 || !volumeTrackEl) return;
    event.preventDefault();
    event.stopPropagation();
    volumeTrackEl.setPointerCapture(event.pointerId);
    volumeDragging = true;
    setVolumeLevel(ratioFromPointer(event, volumeTrackEl));
  }

  function handleVolumePointerMove(event: PointerEvent) {
    if (!volumeDragging || !volumeTrackEl) return;
    setVolumeLevel(ratioFromPointer(event, volumeTrackEl));
  }

  function handleVolumePointerEnd(event: PointerEvent) {
    if (!volumeDragging) return;
    if (volumeTrackEl?.hasPointerCapture(event.pointerId)) {
      volumeTrackEl.releasePointerCapture(event.pointerId);
    }
    volumeDragging = false;
  }

  function handleVolumeKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      setVolumeLevel(effectiveVolume - 0.1);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      setVolumeLevel(effectiveVolume + 0.1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      setVolumeLevel(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      setVolumeLevel(1);
    }
  }

  function handleFullscreenChange() {
    isFullscreen = Boolean(
      typeof document !== 'undefined' && containerEl && document.fullscreenElement === containerEl,
    );
  }

  /** Keyboard playback shortcuts; returns true when handled. */
  export function handleKeydown(event: KeyboardEvent): boolean {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.isComposing ||
      speedMenuOpen ||
      isTextEntryTarget(event.target)
    ) {
      return false;
    }
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.getAttribute('role') === 'slider') return false;
    const key = event.key.toLowerCase();
    if (key === ' ' && target?.closest('button, [role="menuitem"], [role="menuitemradio"]')) {
      return false;
    }
    if (key === ' ' || key === 'k') {
      event.preventDefault();
      event.stopPropagation();
      togglePlay();
      return true;
    }
    if (key === 'm') {
      event.preventDefault();
      event.stopPropagation();
      toggleMute();
      return true;
    }
    if (key === 'f') {
      event.preventDefault();
      event.stopPropagation();
      void toggleFullscreen();
      return true;
    }
    if (key === 'arrowleft') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(-5);
      return true;
    }
    if (key === 'arrowright') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(5);
      return true;
    }
    if (key === 'j') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(-10);
      return true;
    }
    if (key === 'l') {
      event.preventDefault();
      event.stopPropagation();
      seekBy(10);
      return true;
    }
    return false;
  }
</script>

<svelte:document onfullscreenchange={handleFullscreenChange} />

<!-- i18n-ignore (snippet parameter type annotation, not UI text) -->
{#snippet speedTrigger({ props }: { props: Record<string, unknown> })}
  <Button
    {...props}
    variant="plain"
    size="compact"
    wrapContent={false}
    active={speedMenuOpen}
    class="video-control-speed h-7 min-w-9 rounded-md px-2 type-caption tabular-nums focus-visible:outline-none"
    aria-label={m.ui_videoPlayer_playbackSpeed_ariaLabel()}
  >
    {formatRate(playbackRate)}
  </Button>
{/snippet}

{#if errorMode === 'replace' && (shownError || preparing)}
  <div class="flex flex-col items-center gap-3 p-6 text-center type-body text-muted-foreground">
    <p class="break-all text-foreground">{name}</p>
    {#if preparing}
      <p role="status">{m.editor_fileViewer_videoPreparing_label()}</p>
    {:else}
      <p role="alert">
        {shownError === 'network'
          ? m.editor_fileViewer_videoLoad_error()
          : m.editor_fileViewer_videoUnsupported_label()}
      </p>
    {/if}
    {#if allowDownload && onDownload}
      <Button variant="secondary" size="sm" onclick={onDownload} disabled={downloading}>
        {m.layout_fileTab_downloadFile_label()}
      </Button>
    {/if}
  </div>
{:else}
  <div
    class={cn(
      'flex max-h-full max-w-full flex-col items-center justify-center gap-3',
      wrapperClass,
    )}
  >
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div
      bind:this={containerEl}
      data-video-player
      class={cn(
        'video-player-stage group/player relative flex max-h-full max-w-full min-h-48 min-w-72 items-center justify-center overflow-hidden rounded-lg',
        isFullscreen && 'h-full w-full min-h-0 min-w-0 rounded-none',
        containerClass,
      )}
      onpointerenter={() => {
        hovered = true;
        bumpActivity();
      }}
      onpointermove={() => bumpActivity()}
      onpointerleave={() => {
        hovered = false;
      }}
      onfocusin={() => {
        focusedWithin = true;
        bumpActivity();
      }}
      onfocusout={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !containerEl?.contains(next)) {
          focusedWithin = false;
        }
      }}
      onkeydown={(event) => handleKeydown(event)}
      oncontextmenu={onContextMenu}
    >
      <!-- svelte-ignore a11y_media_has_caption (workspace and agent videos have no caption track) -->
      <video
        bind:this={videoEl}
        src={resolvedSrc}
        {poster}
        preload="metadata"
        playsinline
        class={cn('block object-contain', isFullscreen ? 'h-full w-full' : videoClass)}
        aria-label={name}
        data-testid={videoTestId}
        onclick={(event) => {
          event.stopPropagation();
          togglePlay();
        }}
        ondblclick={(event) => {
          event.stopPropagation();
          void toggleFullscreen();
        }}
        onloadedmetadata={handleLoadedMetadata}
        ondurationchange={(event) => {
          const d = (event.currentTarget as HTMLVideoElement).duration;
          if (Number.isFinite(d) && d > 0) duration = d;
        }}
        ontimeupdate={(event) => {
          if (!scrubbing) currentTime = (event.currentTarget as HTMLVideoElement).currentTime;
        }}
        onprogress={syncBuffered}
        onplay={() => {
          paused = false;
          ended = false;
          bumpActivity();
        }}
        onpause={() => {
          paused = true;
        }}
        onended={() => {
          paused = true;
          ended = true;
        }}
        onvolumechange={(event) => {
          const el = event.currentTarget as HTMLVideoElement;
          volume = el.volume;
          muted = el.muted;
        }}
        onratechange={(event) => {
          playbackRate = (event.currentTarget as HTMLVideoElement).playbackRate;
        }}
        onerror={handleVideoError}
      >
        {m.chat_videoBlock_unsupported_description()}
      </video>

      {#if !shownError && !preparing}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <div
          role="toolbar"
          tabindex="-1"
          aria-label={name}
          data-testid="video-player-controls"
          class={cn(
            'video-control-bar absolute inset-x-0 bottom-0 flex flex-col gap-1 px-3 pb-2.5 pt-8 transition-opacity duration-spring-moderate ease-spring-moderate motion-reduce:transition-none',
            controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
          onclick={(event) => event.stopPropagation()}
        >
          <!-- Scrub bar -->
          <div
            bind:this={scrubTrackEl}
            role="slider"
            tabindex="0"
            aria-label={m.ui_videoPlayer_seek_ariaLabel()}
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(currentTime)}
            aria-valuetext={`${formatTimecode(currentTime)} / ${formatTimecode(duration)}`}
            data-testid="video-player-scrubber"
            class="group/scrub relative flex h-4 w-full cursor-pointer touch-none select-none items-center focus-visible:outline-none"
            onpointerdown={handleScrubPointerDown}
            onpointermove={handleScrubPointerMove}
            onpointerup={handleScrubPointerEnd}
            onpointercancel={handleScrubPointerEnd}
            onpointerleave={() => {
              if (!scrubbing) hoverScrubTime = null;
            }}
            onkeydown={handleScrubKeydown}
          >
            {#if hoverScrubTime !== null && duration > 0}
              <span
                aria-hidden="true"
                class="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md surface-inverse px-1.5 py-0.5 type-caption tabular-nums shadow-(--elevation-raised)"
                style:left={`clamp(1.75rem, ${hoverScrubPercent}%, calc(100% - 1.75rem))`}
              >
                {formatTimecode(hoverScrubTime)}
              </span>
            {/if}
            <span
              aria-hidden="true"
              class="video-scrub-track relative h-1 w-full overflow-hidden rounded-full transition-[height] duration-spring-fast ease-spring-fast group-hover/scrub:h-1.5 group-focus-visible/scrub:h-1.5 motion-reduce:transition-none"
            >
              <span
                class="video-scrub-buffered absolute inset-y-0 left-0 rounded-full"
                style:width={`${bufferedPercent}%`}
              ></span>
              <span
                class="video-scrub-fill absolute inset-y-0 left-0 rounded-full"
                style:width={`${progressPercent}%`}
              ></span>
            </span>
            <span
              aria-hidden="true"
              class={cn(
                'video-scrub-thumb pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-(--elevation-raised) transition-opacity duration-spring-fast ease-spring-fast motion-reduce:transition-none',
                scrubbing
                  ? 'opacity-100'
                  : 'opacity-0 group-hover/scrub:opacity-100 group-focus-visible/scrub:opacity-100',
              )}
              style:left={`${progressPercent}%`}
            ></span>
          </div>

          <!-- Controls row -->
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-1">
              <Button
                variant="plain"
                size="icon-sm"
                wrapContent={false}
                class="video-control-btn h-7 w-7 rounded-md focus-visible:outline-none"
                aria-label={paused
                  ? m.ui_videoPlayer_play_ariaLabel()
                  : m.ui_videoPlayer_pause_ariaLabel()}
                onclick={togglePlay}
              >
                {#if paused}
                  <PlayIcon size={15} weight="fill" />
                {:else}
                  <PauseIcon size={15} weight="fill" />
                {/if}
              </Button>

              <div class="group/vol flex items-center gap-1">
                <Button
                  variant="plain"
                  size="icon-sm"
                  wrapContent={false}
                  class="video-control-btn h-7 w-7 rounded-md focus-visible:outline-none"
                  aria-label={effectiveVolume === 0
                    ? m.ui_videoPlayer_unmute_ariaLabel()
                    : m.ui_videoPlayer_mute_ariaLabel()}
                  onclick={toggleMute}
                >
                  {#if effectiveVolume === 0}
                    <SpeakerSlashIcon size={16} />
                  {:else if effectiveVolume < 0.5}
                    <SpeakerLowIcon size={16} />
                  {:else}
                    <SpeakerHighIcon size={16} />
                  {/if}
                </Button>

                <div
                  bind:this={volumeTrackEl}
                  role="slider"
                  tabindex="0"
                  aria-label={m.ui_videoPlayer_volume_ariaLabel()}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(effectiveVolume * 100)}
                  class="hidden h-5 w-14 cursor-pointer touch-none select-none items-center px-1 focus-visible:outline-none sm:flex"
                  onpointerdown={handleVolumePointerDown}
                  onpointermove={handleVolumePointerMove}
                  onpointerup={handleVolumePointerEnd}
                  onpointercancel={handleVolumePointerEnd}
                  onkeydown={handleVolumeKeydown}
                >
                  <span aria-hidden="true" class="video-vol-track relative h-1 w-full rounded-full">
                    <span
                      class="video-scrub-fill absolute inset-y-0 left-0 rounded-full"
                      style:width={`${effectiveVolume * 100}%`}
                    ></span>
                    <span
                      class="video-scrub-thumb absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full shadow-(--elevation-raised)"
                      style:left={`${effectiveVolume * 100}%`}
                    ></span>
                  </span>
                </div>
              </div>

              <span
                class="video-time ml-1 select-none whitespace-nowrap type-caption tabular-nums"
                data-testid="video-player-time"
              >
                {formatTimecode(currentTime)}
                <span class="video-time-total"> / {formatTimecode(duration)}</span>
              </span>
            </div>

            <div class="flex shrink-0 items-center gap-0.5">
              <Menu.Root bind:open={speedMenuOpen}>
                <Menu.Trigger
                  child={speedTrigger}
                  aria-label={m.ui_videoPlayer_playbackSpeed_ariaLabel()}
                  onclick={(event: MouseEvent) => event.stopPropagation()}
                />
                <Menu.Content
                  class={cn('min-w-24', menuContentClass)}
                  portalProps={isFullscreen && containerEl ? { to: containerEl } : undefined}
                  align="end"
                  side="top"
                >
                  <Menu.RadioGroup value={String(playbackRate)} onValueChange={setPlaybackSpeed}>
                    {#each PLAYBACK_RATES as rate (rate)}
                      <Menu.RadioItem value={String(rate)} closeOnSelect>
                        {formatRate(rate)}
                      </Menu.RadioItem>
                    {/each}
                  </Menu.RadioGroup>
                </Menu.Content>
              </Menu.Root>

              {#if canUsePip}
                <Button
                  variant="plain"
                  size="icon-sm"
                  wrapContent={false}
                  class="video-control-btn h-7 w-7 rounded-md focus-visible:outline-none"
                  aria-label={isPip
                    ? m.ui_videoPlayer_exitPictureInPicture_ariaLabel()
                    : m.ui_videoPlayer_pictureInPicture_ariaLabel()}
                  onclick={() => void togglePip()}
                >
                  <PictureInPictureIcon size={16} />
                </Button>
              {/if}

              <Button
                variant="plain"
                size="icon-sm"
                wrapContent={false}
                class="video-control-btn h-7 w-7 rounded-md focus-visible:outline-none"
                aria-label={isFullscreen
                  ? m.ui_videoPlayer_exitFullscreen_ariaLabel()
                  : m.ui_videoPlayer_fullscreen_ariaLabel()}
                onclick={() => void toggleFullscreen()}
              >
                {#if isFullscreen}
                  <CornersInIcon size={16} />
                {:else}
                  <CornersOutIcon size={16} />
                {/if}
              </Button>
            </div>
          </div>
        </div>
      {/if}
    </div>

    {#if errorMode === 'inline' && preparing}
      <p class="video-inline-status type-body" role="status">
        {m.editor_fileViewer_videoPreparing_label()}
      </p>
    {:else if errorMode === 'inline' && shownError}
      <p class="video-inline-status type-body" role="status">
        {m.chat_videoBlock_unavailable_description()}
      </p>
    {/if}
  </div>
{/if}

<style>
  .video-player-stage {
    background-color: rgb(var(--theme-light-overlay));
  }

  .video-control-bar {
    background: linear-gradient(
      to top,
      rgb(var(--theme-light-overlay) / 0.8),
      rgb(var(--theme-light-overlay) / 0.45) 55%,
      transparent
    );
    color: rgb(var(--theme-dark-overlay));
  }

  .video-scrub-track {
    background-color: rgb(var(--theme-dark-overlay) / 0.25);
  }

  :global(.group\/scrub:focus-visible) .video-scrub-track {
    box-shadow: 0 0 0 2px rgb(var(--theme-dark-overlay) / 0.8);
  }

  .video-scrub-buffered {
    background-color: rgb(var(--theme-dark-overlay) / 0.35);
  }

  .video-scrub-fill,
  .video-scrub-thumb {
    background-color: rgb(var(--theme-dark-overlay));
  }

  .video-vol-track {
    background-color: rgb(var(--theme-dark-overlay) / 0.3);
  }

  .video-time {
    color: rgb(var(--theme-dark-overlay) / 0.9);
  }

  .video-time-total {
    color: rgb(var(--theme-dark-overlay) / 0.6);
  }

  .video-inline-status {
    color: rgb(var(--theme-dark-overlay) / 0.8);
  }

  :global(.video-control-btn) {
    color: rgb(var(--theme-dark-overlay));
  }

  :global(.video-control-speed) {
    color: rgb(var(--theme-dark-overlay) / 0.9);
  }

  :global(.video-control-btn:hover),
  :global(.video-control-speed:hover) {
    background-color: rgb(var(--theme-dark-overlay) / 0.15);
    color: rgb(var(--theme-dark-overlay));
  }

  :global(.video-control-btn:focus-visible),
  :global(.video-control-speed:focus-visible) {
    box-shadow: 0 0 0 2px rgb(var(--theme-dark-overlay) / 0.7);
  }
</style>
