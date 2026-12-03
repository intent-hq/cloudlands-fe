import type { ContentBlock } from '$shared/types';
import { getProposalFromBlock } from '$shared/types/proposal-resource';
import type { ContentBlockGroup, RenderContentBlock } from '$lib/utils/messageParser';

type NavLinkBlock = ContentBlock & {
  kind?: 'nav-link';
  target: string;
  label?: string;
};

export function isNavLinkBlock(block: ContentBlock): block is NavLinkBlock {
  const candidate = block as NavLinkBlock;
  return (
    (candidate.kind === 'nav-link' || candidate.type === 'nav-link') &&
    typeof candidate.target === 'string'
  );
}

function addBulkProposalWorkspaceIds(block: ContentBlock, ids: Set<string>) {
  const proposal = getProposalFromBlock(block);
  if (proposal?.kind !== 'bulk-op') return;
  if (
    proposal.payload.operation !== 'workspace.bulkArchive' &&
    proposal.payload.operation !== 'workspace.bulkDelete'
  ) {
    return;
  }

  proposal.payload.ids.forEach((id: string) => ids.add(id));
}

export function collectBulkProposalWorkspaceIds(blocks: RenderContentBlock[]): Set<string> {
  const ids = new Set<string>();
  blocks.forEach((block) => {
    if (block.type === 'content_group') {
      (block as ContentBlockGroup).children.forEach((child) =>
        addBulkProposalWorkspaceIds(child, ids),
      );
    } else {
      addBulkProposalWorkspaceIds(block as ContentBlock, ids);
    }
  });
  return ids;
}

/**
 * Generate a stable unique key for a render content block.
 * Handles both regular ContentBlocks and ContentBlockGroups.
 */
export function getBlockKey(block: RenderContentBlock, index: number): string {
  // ContentBlockGroup: use group name + index
  if (block.type === 'content_group') {
    const group = block as ContentBlockGroup;
    return `group-${index}-${group.sourceName ?? group.name}`;
  }

  const contentBlock = block as ContentBlock;

  if (isNavLinkBlock(contentBlock)) {
    return `nav-link-${index}-${contentBlock.target}`;
  }

  // If block has an explicit ID, use it (tool_use blocks typically have IDs)
  if (contentBlock.id) {
    return contentBlock.id;
  }

  // For text blocks, use stable index-based key
  if (contentBlock.type === 'text') {
    return `text-${index}`;
  }

  // For thinking blocks
  if (contentBlock.type === 'thinking') {
    return `thinking-${index}`;
  }

  // For tool_result blocks, use the tool_use_id if available
  if (contentBlock.type === 'tool_result' && contentBlock.tool_use_id) {
    return `result-${contentBlock.tool_use_id}`;
  }

  // Fallback: type + index (should rarely be reached)
  return `${contentBlock.type}-${index}`;
}
