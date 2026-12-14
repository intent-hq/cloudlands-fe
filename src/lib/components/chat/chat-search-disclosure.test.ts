import { describe, expect, it, vi } from 'vitest';
import {
  AUTOMATIC_DISCLOSURE_ID,
  backgroundUpdateSectionDisclosureId,
  backgroundUpdateSectionPath,
  backgroundUpdatesGroupDisclosureId,
  backgroundUpdatesGroupPath,
  groupDisclosureId,
  historyDisclosurePath,
  liveUpdateReplyId,
  queryGroupDisclosure,
  querySearchDisclosure,
  requestSearchDisclosure,
  responseDisclosurePath,
  responseEventsDisclosurePath,
  searchDisclosureEvents,
  thinkingDisclosureId,
  type ChatSectionDisclosurePath,
} from './chat-search-disclosure';

function mountDisclosure(disclosureId: string) {
  const root = document.createElement('div');
  const node = document.createElement('div');
  node.setAttribute('data-chat-search-disclosure-id', disclosureId);
  root.appendChild(node);
  return { root, node };
}

describe('chat-search-disclosure helpers', () => {
  it('round-trips response, response-events, history, and background-update paths with queryGroupDisclosure', () => {
    const cases: Array<{
      label: string;
      path: ChatSectionDisclosurePath;
      disclosureId: string;
      expectedId: string;
    }> = [
      {
        label: 'reply response activity',
        path: responseDisclosurePath('reply-42'),
        disclosureId: groupDisclosureId(responseDisclosurePath('reply-42')),
        expectedId: 'group:response:reply-42',
      },
      {
        label: 'live update preview reply activity',
        path: responseDisclosurePath(liveUpdateReplyId('upd-group-7')),
        disclosureId: groupDisclosureId(responseDisclosurePath(liveUpdateReplyId('upd-group-7'))),
        expectedId: 'group:response:live-upd-group-7',
      },
      {
        label: 'response event group',
        path: responseEventsDisclosurePath('reply-42'),
        disclosureId: groupDisclosureId(responseEventsDisclosurePath('reply-42')),
        expectedId: 'group:response-events:reply-42',
      },
      {
        label: 'live history section',
        path: historyDisclosurePath('req-10'),
        disclosureId: groupDisclosureId(historyDisclosurePath('req-10')),
        expectedId: 'group:live-history:req-10',
      },
      {
        label: 'background updates group container',
        path: backgroundUpdatesGroupPath('upd-detached-group'),
        disclosureId: backgroundUpdatesGroupDisclosureId('upd-detached-group'),
        expectedId: 'group:request-background:upd-detached-group',
      },
      {
        label: 'background update section',
        path: backgroundUpdateSectionPath('upd-detached-group', 'sec-upd-2'),
        disclosureId: backgroundUpdateSectionDisclosureId('upd-detached-group', 'sec-upd-2'),
        expectedId: 'group:request-background:upd-detached-group:sec-upd-2',
      },
    ];

    for (const testCase of cases) {
      expect(testCase.disclosureId, testCase.label).toBe(testCase.expectedId);
      expect(groupDisclosureId(testCase.path), testCase.label).toBe(testCase.disclosureId);

      const { root, node } = mountDisclosure(testCase.disclosureId);
      expect(queryGroupDisclosure(root, testCase.path), testCase.label).toBe(node);
      expect(querySearchDisclosure(root, testCase.disclosureId), testCase.label).toBe(node);
    }
  });

  it('round-trips block-level group, thinking, and automatic disclosure IDs', () => {
    for (const id of [
      groupDisclosureId('b:0'),
      thinkingDisclosureId('b:1:c:2'),
      AUTOMATIC_DISCLOSURE_ID,
    ]) {
      const { root, node } = mountDisclosure(id);
      expect(querySearchDisclosure(root, id)).toBe(node);
    }
  });

  it('escapes special characters in disclosure IDs when querying the DOM', () => {
    const groupId = 'group "quoted" \\ [1]:tail';
    const sectionId = 'sec:a"b\\c';
    const path = backgroundUpdateSectionPath(groupId, sectionId);
    const disclosureId = backgroundUpdateSectionDisclosureId(groupId, sectionId);
    const { root, node } = mountDisclosure(disclosureId);

    expect(queryGroupDisclosure(root, path)).toBe(node);
  });

  it('returns undefined when root is nullish or disclosure does not exist', () => {
    const path = backgroundUpdateSectionPath('g1', 's1');
    expect(queryGroupDisclosure(null, path)).toBeUndefined();
    expect(queryGroupDisclosure(undefined, path)).toBeUndefined();
    expect(queryGroupDisclosure(document.createElement('div'), path)).toBeUndefined();
    expect(querySearchDisclosure(null, AUTOMATIC_DISCLOSURE_ID)).toBeUndefined();
  });

  it('dispatches expand and restore events on the queried disclosure element', () => {
    const path = backgroundUpdateSectionPath('upd-1', 'sec-2');
    const { root, node } = mountDisclosure(backgroundUpdateSectionDisclosureId('upd-1', 'sec-2'));
    const onExpand = vi.fn();
    const onRestore = vi.fn();
    const action = searchDisclosureEvents(node, { onExpand, onRestore });

    const queried = queryGroupDisclosure(root, path);
    expect(queried).toBe(node);
    if (!queried) throw new Error('expected disclosure element');

    requestSearchDisclosure(queried, true);
    requestSearchDisclosure(queried, false);

    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledTimes(1);

    action.destroy();
    requestSearchDisclosure(queried, true);
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  it('rejects unprefixed disclosure paths at type-check time', () => {
    const root = document.createElement('div');
    const rawId = 'upd-detached-group:sec-upd-2';
    // @ts-expect-error raw unprefixed IDs must not satisfy ChatSectionDisclosurePath
    expect(queryGroupDisclosure(root, rawId)).toBeUndefined();
  });
});
