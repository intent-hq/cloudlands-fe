import { on } from 'svelte/events';
import { benchGroupOrderPreference } from './bench-preferences';
import { moveBenchGroup, orderedBenchGroups } from './bench-order';
import { PINNED_WORKSPACE_LABEL } from '$store/renderer/slices/sidebar-nav/workspace-labels';

type Section = { key: string; label: string };
type Row = { connection: string; id: string; repository: string };
const dragType = 'application/x-intent-bench-workspace';

export function createBenchLabelDrag(save: (row: Row, label: string | null) => void) {
  let source = $state.raw<{ row: Row; key: string } | null>(null);
  let target = $state('');
  let group = $state('');
  let saved = $state(benchGroupOrderPreference.read() ?? []);
  $effect(() => benchGroupOrderPreference.subscribe((next) => (saved = next ?? [])));

  function startGroup(event: DragEvent, key: string) {
    if (!event.dataTransfer || key === 'pinned') return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-intent-bench-group', key);
    group = key;
  }

  function end() {
    group = '';
    source = null;
    target = '';
  }

  function start(event: DragEvent, row: Row, key: string) {
    if (!event.dataTransfer) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData(dragType, '1');
    source = { row, key };
  }

  function destination(event: DragEvent, section: Section) {
    if (!source || !event.dataTransfer?.types.includes(dragType) || source.key === section.key)
      return;
    if (section.key === 'pinned') return PINNED_WORKSPACE_LABEL;
    if (section.key.startsWith('label:')) return section.label;
    if (section.key === 'all' || section.key === 'repo:' + source.row.repository) return null;
  }

  function labelDrop(node: HTMLElement, section: Section) {
    const over = on(node, 'dragover', (event) => {
      if (!event.dataTransfer || destination(event, section) === undefined) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      target = section.key;
    });
    const leave = on(node, 'dragleave', (event) => {
      if (event.relatedTarget instanceof Node && node.contains(event.relatedTarget)) return;
      if (target === section.key) target = '';
    });
    const drop = on(node, 'drop', (event) => {
      const label = destination(event, section);
      if (!source || label === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      const { row } = source;
      end();
      save(row, label);
    });
    return {
      update(next: Section) {
        section = next;
      },
      destroy() {
        over();
        leave();
        drop();
      },
    };
  }

  function groupDrop(node: HTMLElement, keys: string[]) {
    let marker: HTMLElement | undefined;
    function clear() {
      marker?.removeAttribute('data-insert');
      marker = undefined;
    }
    function locate(event: DragEvent) {
      clear();
      if (!group || !event.dataTransfer) return;
      const header = (event.target as Element).closest<HTMLElement>('[data-bench-group]');
      const key = header?.dataset.benchGroup;
      if (!header || !key || key === group || key === 'pinned') return;
      const rect = header.getBoundingClientRect();
      const after = event.clientY >= rect.top + rect.height / 2;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      marker = header;
      header.dataset.insert = after ? 'after' : 'before';
      return { key, after };
    }
    const over = on(node, 'dragover', locate);
    const leave = on(node, 'dragleave', (event) => {
      if (!(event.relatedTarget instanceof Node && node.contains(event.relatedTarget))) clear();
    });
    const finish = on(node, 'dragend', clear);
    const drop = on(node, 'drop', (event) => {
      const hit = locate(event);
      if (!hit) return;
      saved = moveBenchGroup(saved, keys, group, hit.key, hit.after);
      benchGroupOrderPreference.write(saved);
      clear();
      end();
    });
    return {
      update(next: string[]) {
        keys = next;
      },
      destroy() {
        over();
        leave();
        finish();
        drop();
        clear();
      },
    };
  }

  return {
    groupDrop,
    startGroup,
    orderedKeys: (keys: string[]) => orderedBenchGroups(saved, keys),
    start,
    end,
    labelDrop,
    get active() {
      return source !== null || !!group;
    },
    get target() {
      return target;
    },
  };
}
