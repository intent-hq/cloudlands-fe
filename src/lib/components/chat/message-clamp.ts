import { prefersReducedMotion } from '$lib/utils/reduced-motion';

/** Lines a clamped message keeps visible. */
export const MESSAGE_CLAMP_LINES = 6;
/** A message clamps only when it runs past this many lines, so a toggle never hides a line or two. */
export const MESSAGE_CLAMP_THRESHOLD_LINES = 9;

export interface MessageClampOptions {
  enabled: boolean;
  expanded: boolean;
  onOverflowChange: (overflows: boolean) => void;
}

/**
 * Height clamp for rendered message bodies. A line clamp cannot hold markdown, whose
 * paragraphs, lists and images are separate blocks; this measures the rendered height
 * in the body's own line height instead, so plain text and markdown clamp alike.
 */
export function messageClamp(node: HTMLElement, initial: MessageClampOptions) {
  let options = initial;
  let overflows = false;
  let releaseExpanded: (() => void) | undefined;

  const lineHeight = () => {
    const style = getComputedStyle(node);
    const value = parseFloat(style.lineHeight);
    return Number.isFinite(value) ? value : parseFloat(style.fontSize) * 1.5;
  };

  function apply(animate: boolean) {
    releaseExpanded?.();
    if (!options.enabled || !overflows) {
      node.style.maxHeight = '';
      node.style.overflow = '';
      delete node.dataset.messageClamped;
      return;
    }
    if (!options.expanded) {
      node.style.maxHeight = `${lineHeight() * MESSAGE_CLAMP_LINES}px`;
      node.style.overflow = 'hidden';
      node.dataset.messageClamped = '';
      return;
    }
    delete node.dataset.messageClamped;
    if (!animate || prefersReducedMotion()) {
      node.style.maxHeight = '';
      node.style.overflow = '';
      return;
    }
    // Opens downward to the full height, then lets the body size itself again.
    node.style.maxHeight = `${node.scrollHeight}px`;
    const done = () => {
      releaseExpanded?.();
      node.style.maxHeight = '';
      node.style.overflow = '';
    };
    const timer = setTimeout(done, 400);
    const onEnd = (event: TransitionEvent) => {
      if (event.target === node && event.propertyName === 'max-height') done();
    };
    node.addEventListener('transitionend', onEnd);
    releaseExpanded = () => {
      clearTimeout(timer);
      node.removeEventListener('transitionend', onEnd);
      releaseExpanded = undefined;
    };
  }

  function measure() {
    if (!options.enabled) {
      if (overflows) options.onOverflowChange((overflows = false));
      apply(false);
      return;
    }
    const next = node.scrollHeight > lineHeight() * MESSAGE_CLAMP_THRESHOLD_LINES + 1;
    if (next !== overflows) {
      overflows = next;
      options.onOverflowChange(next);
    }
    // Content that settles while the body opens keeps the opening target current.
    if (releaseExpanded) node.style.maxHeight = `${node.scrollHeight}px`;
    else apply(false);
  }

  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
  resize?.observe(node);
  const mutation =
    typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(measure);
  mutation?.observe(node, { childList: true, subtree: true, characterData: true });
  // Images inside markdown settle their height after load.
  node.addEventListener('load', measure, true);
  measure();

  return {
    update(next: MessageClampOptions) {
      const toggled = next.expanded !== options.expanded;
      options = next;
      if (toggled) apply(true);
      else measure();
    },
    destroy() {
      releaseExpanded?.();
      resize?.disconnect();
      mutation?.disconnect();
      node.removeEventListener('load', measure, true);
    },
  };
}
