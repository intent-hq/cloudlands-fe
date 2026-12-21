// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { panelSnapshot } from './panel-snapshot';

it('distinguishes missing, loading and loaded content without exporting tab data', () => {
  const root = document.createElement('div');
  const tabs = [
    { id: 'private', type: 'note', title: 'private' },
    { id: 'url', type: 'browser', browserUrl: 'private' },
  ] as const;
  root.innerHTML =
    '<div class="panel-content"><div class="tab-content-wrapper" data-tab-id="url"><div data-component-loaded="true">private</div></div></div>';
  const read = (active = true) => panelSnapshot(root, tabs, 'private', active);
  expect(read()).toEqual({
    active: true,
    tabs: ['note', 'browser'],
    selectedIndex: 0,
    rendered: [{ index: 1, loaded: true }],
    missingSelectedContent: true,
  });
  expect(read(false).missingSelectedContent).toBe(false);
  root
    .querySelector('.panel-content')!
    .insertAdjacentHTML(
      'beforeend',
      '<div class="tab-content-wrapper" data-tab-id="private"><div data-component-loaded="false"></div></div>',
    );
  expect(read().missingSelectedContent).toBe(false);
  expect(read().rendered[1]).toEqual({ index: 0, loaded: false });
  expect(JSON.stringify(read())).not.toContain('private');
});
