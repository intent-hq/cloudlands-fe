import { on } from 'svelte/events';
import { PINNED_WORKSPACE_LABEL } from '$store/renderer/slices/sidebar-nav/workspace-labels';

type Section = { key: string; label: string };
type Row = { connection: string; id: string; repository: string };
const dragType = 'application/x-intent-bench-workspace';

export function createBenchLabelDrag(save: (row: Row, label: string | null) => void) {
  let source = $state.raw<{ row: Row; key: string } | null>(null);
  let target = $state('');

  function end() {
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
    start,
    end,
    labelDrop,
    get active() {
      return source !== null;
    },
    get target() {
      return target;
    },
  };
}
