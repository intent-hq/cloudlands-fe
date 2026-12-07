import {
  scheduleLayoutRead,
  scheduleLayoutWrite,
  type CancelLayoutTask,
} from '$lib/utils/layout-phases';
import { prefersReducedMotion, onReducedMotionChange } from '$lib/utils/reduced-motion';
import './svelte-motion-match-media-fallback';
import type { Action } from 'svelte/action';
import { Spring, type SpringTierName } from './springs';

interface AnimatedHeightOptions {
  open?: boolean;
  tier?: SpringTierName;
  /** Fires once a collapse settles at zero, so callers can unmount retained content. */
  onClosed?: () => void;
  /** Explicit owner when the content contains independently animated disclosures. */
  content?: HTMLElement;
  /** Preserve the current layout when motion is acquired for a user interaction. */
  initialHeight?: number;
  /** Called after the latest target has settled and its final height is written. */
  onSettled?: () => void;
}

type AnimatedHeightParameter = boolean | AnimatedHeightOptions | undefined;

function resolveOptions(
  parameter: AnimatedHeightParameter,
): AnimatedHeightOptions & { open: boolean; tier: SpringTierName } {
  return typeof parameter === 'object'
    ? { ...parameter, open: parameter.open ?? true, tier: parameter.tier ?? 'slow' }
    : { open: parameter ?? true, tier: 'slow' };
}

function measuredHeight(node: HTMLElement, owner?: HTMLElement): number {
  const targets = node.querySelectorAll<HTMLElement>('[data-animated-height-target]');
  const content =
    owner ?? (targets.item(targets.length - 1) || (node.firstElementChild as HTMLElement | null));
  if (!content) return node.scrollHeight;
  // CSS height needs layout pixels, not the zoomed/transformed visual rectangle.
  const style = getComputedStyle(content);
  const height = Number.parseFloat(style.height);
  if (!Number.isFinite(height)) return content.offsetHeight;
  if (style.boxSizing === 'border-box') return height;
  return (
    height +
    ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce(
      (total, property) =>
        total + (Number.parseFloat(style[property as keyof CSSStyleDeclaration] as string) || 0),
      0,
    )
  );
}

/** Eases a wrapper's real height from its current position without overshoot. */
export const animatedHeight: Action<HTMLElement, AnimatedHeightParameter> = (
  node,
  parameter = true,
) => {
  const options = resolveOptions(parameter);
  let { open, onClosed, content: owner, onSettled } = options;
  const initialHeight =
    typeof options.initialHeight === 'number' && Number.isFinite(options.initialHeight)
      ? Math.max(0, options.initialHeight)
      : undefined;
  // Initially open content retains its natural layout until the first read phase.
  // Historical mounts snap to that measurement rather than animating from zero.
  const height = new Spring(initialHeight ?? 0, options.tier);
  let initialized = !open || initialHeight !== undefined;
  let writtenHeight: number | undefined;
  let destroyed = false;
  let cancelRead: CancelLayoutTask | undefined;
  let cancelTarget: CancelLayoutTask | undefined;
  let cancelStyle: CancelLayoutTask | undefined;
  let cancelSettled: CancelLayoutTask | undefined;
  let targetRevision = 0;
  const previousOverflow = node.style.overflow;
  const previousHeight = node.style.height;

  const writeHeight = () => {
    node.style.overflow = 'clip';
    writtenHeight = height.current;
    node.style.height = `${writtenHeight}px`;
  };
  // Explicit acquisition happens before the caller changes its content. Pin
  // that already-visible height now so the first expanded frame cannot jump.
  if (initialHeight !== undefined) writeHeight();
  const disposeEffect = $effect.root(() => {
    $effect(() => {
      // Subscribe here; the write consumes the latest value after all reads.
      const current = height.current;
      if (!initialized || destroyed || current === writtenHeight) return;
      cancelStyle?.();
      cancelStyle = scheduleLayoutWrite(() => {
        cancelStyle = undefined;
        if (!destroyed) writeHeight();
      });
    });
  });

  const retarget = () => {
    if (destroyed) return;
    const revision = ++targetRevision;
    cancelRead?.();
    cancelTarget?.();
    cancelSettled?.();
    const setTarget = (target: number) => {
      cancelTarget = scheduleLayoutWrite(() => {
        cancelTarget = undefined;
        if (destroyed) return;
        const settled = height.set(target, { instant: !initialized || prefersReducedMotion() });
        initialized = true;
        if (!open) {
          void settled.then(() => {
            if (!destroyed && revision === targetRevision && !open && height.current === 0)
              onClosed?.();
          });
        }
        cancelStyle?.();
        cancelStyle = undefined;
        writeHeight();
        if (onSettled) {
          void settled.then(() => {
            if (destroyed || revision !== targetRevision) return;
            cancelSettled = scheduleLayoutWrite(() => {
              cancelSettled = undefined;
              if (destroyed || revision !== targetRevision) return;
              writeHeight();
              onSettled?.();
            });
          });
        }
      });
    };
    if (open) {
      cancelRead = scheduleLayoutRead(() => {
        cancelRead = undefined;
        setTarget(measuredHeight(node, owner));
      });
    } else {
      setTarget(0);
    }
  };
  const handleMotionPreference = () => {
    if (prefersReducedMotion()) retarget();
  };
  const observer =
    typeof ResizeObserver === 'undefined'
      ? undefined
      : new ResizeObserver(() => {
          if (open) retarget();
        });
  let observedContent: Element | null = null;
  const observeContent = () => {
    const targets = node.querySelectorAll<HTMLElement>('[data-animated-height-target]');
    const content = owner ?? (targets.item(targets.length - 1) || node.firstElementChild || node);
    if (content === observedContent) return;
    if (observedContent) observer?.unobserve(observedContent);
    observedContent = content;
    observer?.observe(content);
  };
  observeContent();
  const mutationObserver =
    typeof MutationObserver === 'undefined'
      ? undefined
      : new MutationObserver(() => {
          if (destroyed) return;
          observeContent();
          if (open) retarget();
        });
  mutationObserver?.observe(node, { childList: true, subtree: true });
  const stopMotionListener = onReducedMotionChange(handleMotionPreference);
  retarget();

  return {
    update(nextParameter = true) {
      ({ open, onClosed, content: owner, onSettled } = resolveOptions(nextParameter));
      observeContent();
      retarget();
    },
    destroy() {
      destroyed = true;
      cancelRead?.();
      cancelTarget?.();
      cancelStyle?.();
      cancelSettled?.();
      void height.set(height.current, { instant: true });
      observer?.disconnect();
      mutationObserver?.disconnect();
      stopMotionListener();
      disposeEffect();
      node.style.height = previousHeight;
      node.style.overflow = previousOverflow;
    },
  };
};
