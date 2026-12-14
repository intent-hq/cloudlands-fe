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
  const groups = createGroupDrag();

  function end() {
    groups.end();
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

  return {
    groups,
    start,
    end,
    labelDrop,
    get active() {
      return source !== null || groups.active;
    },
    get target() {
      return target;
    },
  };
}

export function createGroupDrag() {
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
  }

  function move(keys: string[], from: string, to: string, after: boolean) {
    saved = moveBenchGroup(saved, keys, from, to, after);
    benchGroupOrderPreference.write(saved);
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
      const last = header?.hasAttribute('data-group-end');
      const key = last ? keys.at(-1) : header?.dataset.benchGroup;
      if (!header || !key || key === group || key === 'pinned') return;
      const rect = header.getBoundingClientRect();
      const after = last || event.clientY >= rect.top + rect.height / 2;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      marker = header;
      header.dataset.insert = after && !last ? 'after' : 'before';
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
      move(keys, group, hit.key, hit.after);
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
    orderedLabels(values: readonly string[]) {
      const labels = new Map(
        values.map((label) => ['label:' + label.trim().toLocaleLowerCase(), label] as const),
      );
      return orderedBenchGroups(saved, [...labels.keys()]).map((key) => labels.get(key)!);
    },
    orderedKeys: (keys: string[]) => orderedBenchGroups(saved, keys),
    keydown(event: KeyboardEvent, key: string, keys: string[]) {
      if (!event.altKey || key === 'pinned' || !keys.includes(key)) return;
      const index = keys.indexOf(key);
      const to =
        event.key === 'End'
          ? keys.at(-1)
          : event.key === 'ArrowDown'
            ? keys[index + 1]
            : event.key === 'ArrowUp'
              ? keys[index - 1]
              : undefined;
      if (!to || to === key || to === 'pinned') return;
      event.preventDefault();
      event.stopPropagation();
      move(keys, key, to, event.key !== 'ArrowUp');
    },
    end,
    get active() {
      return !!group;
    },
  };
}
