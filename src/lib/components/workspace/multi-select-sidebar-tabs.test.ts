import { describe, expect, it } from 'vitest';
import {
  normalizeSelectedTabs,
  orderSelectedTabs,
  withRevealedTab,
} from './multi-select-sidebar-tabs';
import { selectMultiSelectSidebarSelectedTabIds } from '$store/renderer/slices/sidebar-nav/sidebar-nav-selectors';
import type { StoreState } from '$store/renderer/types';

const withContent = { browsers: true, shells: true };

describe('multi-select sidebar tabs', () => {
  it('keeps valid selections and migrates the old overview to agents', () => {
    expect([...normalizeSelectedTabs(['unknown', 'changes', 'files'])]).toEqual([
      'changes',
      'files',
    ]);
    expect([...normalizeSelectedTabs(['browser', 'shell'], withContent)]).toEqual([
      'browser',
      'shell',
    ]);
    expect([...normalizeSelectedTabs(['unknown'])]).toEqual(['agents']);
    expect([...normalizeSelectedTabs(['overview'])]).toEqual(['agents']);
    expect([...normalizeSelectedTabs([])]).toEqual(['agents']);
  });

  it('drops persisted browser and shell selections for collaborators (multiplayer w3)', () => {
    const collaborator = { ...withContent, collaborator: true };
    expect([...normalizeSelectedTabs(['browser', 'shell'], collaborator)]).toEqual(['agents']);
    expect([...normalizeSelectedTabs(['shell', 'files'], collaborator)]).toEqual(['files']);
  });

  it('keeps Browsers and Shells only while they have something to show', () => {
    expect([...normalizeSelectedTabs(['browser', 'shell'])]).toEqual(['agents']);
    expect([...normalizeSelectedTabs(['browser', 'files'], { shells: true })]).toEqual(['files']);
    expect([...normalizeSelectedTabs(['browser', 'shell'], { browsers: true })]).toEqual([
      'browser',
    ]);
    expect([...normalizeSelectedTabs(['shell'], { shells: true })]).toEqual(['shell']);
  });

  it('allows People for collaborators and drops it when sharing is unavailable', () => {
    expect([...normalizeSelectedTabs(['people'], { collaborator: true, people: true })]).toEqual([
      'people',
    ]);
    expect([...normalizeSelectedTabs(['people'])]).toEqual(['agents']);
    expect([...normalizeSelectedTabs(['people', 'context'], { collaborator: true })]).toEqual([
      'context',
    ]);
  });

  it('keeps Related only for a workspace with a parent or children', () => {
    expect([...normalizeSelectedTabs(['related'], { related: true })]).toEqual(['related']);
    expect([...normalizeSelectedTabs(['related'])]).toEqual(['agents']);
    expect([...normalizeSelectedTabs(['related', 'files'], { people: true })]).toEqual(['files']);
  });

  it('opens People above Agents by default only when the workspace has people', () => {
    const fresh = selectMultiSelectSidebarSelectedTabIds.select(
      { sidebarNav: { multiSelectSelectedTabIdsByWorkspaceId: {} } } as unknown as StoreState,
      'ws-1',
    );
    expect(orderSelectedTabs(normalizeSelectedTabs(fresh, { people: true }))).toEqual([
      'people',
      'agents',
    ]);
    expect(orderSelectedTabs(normalizeSelectedTabs(fresh))).toEqual(['agents']);
    expect(orderSelectedTabs(normalizeSelectedTabs(['agents'], { people: true }))).toEqual([
      'agents',
    ]);
  });
});

it('keeps a Manager saved-script Shell selection while still stripping Browser', () => {
  const manager = { ...withContent, collaborator: true };
  expect([...normalizeSelectedTabs(['shell'], { ...manager, canOperateScripts: true })]).toEqual([
    'shell',
  ]);
  expect([...normalizeSelectedTabs(['browser'], { ...manager, canOperateScripts: true })]).toEqual([
    'agents',
  ]);
  expect([...normalizeSelectedTabs(['shell'], manager)]).toEqual(['agents']);
});

it('drops a persisted Changes selection for plain-folder workspaces only', () => {
  expect([...normalizeSelectedTabs(['changes', 'files'], { plainFolder: true })]).toEqual([
    'files',
  ]);
  expect([...normalizeSelectedTabs(['changes'], { plainFolder: true })]).toEqual(['agents']);
  expect([...normalizeSelectedTabs(['changes'])]).toEqual(['changes']);
});

describe('withRevealedTab', () => {
  const DEFAULT = ['people', 'agents'];

  it('adds the tab after the saved ones', () => {
    expect(withRevealedTab(['context', 'files'], 'related', DEFAULT)).toEqual([
      'context',
      'files',
      'related',
    ]);
  });

  it('keeps an already-selected list as is', () => {
    expect(withRevealedTab(['related', 'agents'], 'related', DEFAULT)).toEqual([
      'related',
      'agents',
    ]);
  });

  it('drops unknown ids', () => {
    expect(withRevealedTab(['bogus', 'context'], 'related', DEFAULT)).toEqual([
      'context',
      'related',
    ]);
  });

  it('keeps the default group when nothing always-shown is saved', () => {
    for (const saved of [[], ['bogus'], ['people'], ['browser', 'shell'], ['related']]) {
      const next = withRevealedTab(saved, 'related', DEFAULT);
      expect(next).toEqual(expect.arrayContaining(['people', 'agents', 'related']));
      expect(new Set(next).size).toBe(next.length);
    }
    expect(withRevealedTab(['bogus'], 'related', DEFAULT)).toEqual(['people', 'agents', 'related']);
  });
});
