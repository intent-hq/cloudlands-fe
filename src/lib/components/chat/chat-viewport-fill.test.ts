import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fillChatViewport } from './chat-viewport-fill';

// Failure cases: ignoring live reading surfaces overfetches; counting nested rows
// stops too early; estimated placeholders mask underfill; missing surface resize
// observation leaves stale fill decisions; raw rows must keep their own behavior.
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
let resize: {
  targets: Set<Element>;
  callback: ResizeObserverCallback;
  observer: ResizeObserver;
};
let cleanup: (() => void) | undefined;

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.stubGlobal(
    'ResizeObserver',
    class implements ResizeObserver {
      targets = new Set<Element>();
      constructor(public callback: ResizeObserverCallback) {
        resize = { targets: this.targets, callback, observer: this };
      }
      observe(target: Element) {
        this.targets.add(target);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
    },
  );
  vi.stubGlobal(
    'MutationObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  frames.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function flushFrames() {
  while (frames.size) {
    const pending = [...frames.entries()];
    frames.clear();
    for (const [, callback] of pending) callback(0);
  }
}

function mount(html: string) {
  const viewport = document.createElement('div');
  viewport.innerHTML = html;
  document.body.append(viewport);
  Object.defineProperty(viewport, 'clientHeight', { value: 600 });
  Object.defineProperty(viewport, 'checkVisibility', { value: () => true });
  for (const node of [viewport, ...viewport.querySelectorAll<HTMLElement>('*')]) {
    node.style.margin = '0px';
    vi.spyOn(node, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, 0, 0, node === viewport ? 600 : Number(node.dataset.height ?? 0)),
    );
  }
  const requestOlder = vi.fn();
  const hydrate = vi.fn();
  cleanup = fillChatViewport(viewport, {
    enabled: true,
    revision: 'initial',
    requestOlder,
    hydrate,
  }).destroy;
  flushFrames();
  return { viewport, requestOlder, hydrate };
}

describe('live request viewport fill', () => {
  it('counts the full conversation including update controls and inter-turn space', () => {
    const { requestOlder } = mount(`
      <div data-live-request-conversation data-height="616">
        <div data-request-background-group data-height="80"><button>Updates</button></div>
        <div data-message-id="current" data-height="30"></div>
      </div>`);
    expect(requestOlder).not.toHaveBeenCalled();
  });

  it('still requests an older page when the live reading surfaces are underfilled', () => {
    const { requestOlder } = mount(`
      <div data-live-request-conversation data-height="240"></div>`);
    expect(requestOlder).toHaveBeenCalledOnce();
  });

  it('subtracts estimated extents and hydrates a resident placeholder before fetching', () => {
    const { requestOlder, hydrate } = mount(`
      <div data-live-request-conversation data-height="900">
        <div data-message-id="answer" data-height="900">
          <div data-lazy-turn-key="answer" data-lazy-visible="false" data-height="800"></div>
        </div>
      </div>`);
    expect(hydrate).toHaveBeenCalledExactlyOnceWith('answer');
    expect(requestOlder).not.toHaveBeenCalled();
  });

  it('counts only outer reading surfaces, without adding their source rows again', () => {
    const { requestOlder } = mount(`
      <div data-live-request-conversation data-height="400">
        <div data-message-id="answer" data-height="300">
          <div data-lazy-turn-key="answer" data-lazy-visible="true" data-height="300"></div>
        </div>
      </div>`);
    expect(requestOlder).toHaveBeenCalledOnce();
  });

  it('remeasures when only a reading surface changes size', () => {
    const { viewport, requestOlder } = mount(`
      <div data-live-request-conversation data-height="620"><div data-message-id="answer" data-height="20"></div></div>`);
    expect(requestOlder).not.toHaveBeenCalled();
    const current = viewport.querySelector<HTMLElement>('[data-live-request-conversation]')!;
    expect(resize.targets.has(current)).toBe(true);
    expect(resize.targets.has(viewport.querySelector('[data-message-id="answer"]')!)).toBe(true);
    current.dataset.height = '300';
    const contentRect = current.getBoundingClientRect();
    const size = { inlineSize: contentRect.width, blockSize: contentRect.height };
    resize.callback(
      [
        {
          target: current,
          contentRect,
          borderBoxSize: [size],
          contentBoxSize: [size],
          devicePixelContentBoxSize: [
            {
              inlineSize: size.inlineSize * window.devicePixelRatio,
              blockSize: size.blockSize * window.devicePixelRatio,
            },
          ],
        },
      ],
      resize.observer,
    );
    flushFrames();
    expect(requestOlder).toHaveBeenCalledOnce();
  });
});

describe('raw viewport fill', () => {
  it.each([
    { height: 650, requests: 0 },
    { height: 200, requests: 1 },
  ])('retains raw row measurement at $height pixels', ({ height, requests }) => {
    const { requestOlder } = mount(`
        <div data-message-id="raw" data-height="${height}">
          <div data-lazy-turn-key="raw" data-lazy-visible="true" data-height="${height}"></div>
        </div>`);
    expect(requestOlder).toHaveBeenCalledTimes(requests);
  });

  it('hydrates estimated raw rows before requesting history', () => {
    const { hydrate, requestOlder } = mount(`
      <div data-lazy-turn-key="raw" data-lazy-visible="false" data-height="900"></div>`);
    expect(hydrate).toHaveBeenCalledExactlyOnceWith('raw');
    expect(requestOlder).not.toHaveBeenCalled();
  });
});
