<script lang="ts">
  let {
    workspaceId,
    filePath,
    gitRootId,
    assetId,
    fileName,
    onPrint,
    printing = false,
  }: {
    workspaceId: string;
    filePath: string;
    gitRootId?: string;
    assetId?: string;
    fileName?: string;
    onPrint?: () => void;
    printing?: boolean;
  } = $props();
</script>

<div
  data-testid="pdf-viewer"
  data-workspace-id={workspaceId}
  data-file-path={filePath}
  data-git-root-id={gitRootId}
  data-asset-id={assetId}
  data-file-name={fileName}
>
  {#if onPrint}
    <button onclick={onPrint} disabled={printing}>Print PDF</button>
  {/if}
</div>
