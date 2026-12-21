<script lang="ts">
  import { onDestroy } from 'svelte';
  import { store } from '$store/renderer/store';
  import { pdfPreviewSaga } from '$store/renderer/slices/pdf-preview/sagas/pdf-preview-saga';
  import PdfViewer from '../components/PdfViewer.svelte';
  let {
    workspaceId,
    filePath,
    readTimeoutMs,
    loadTimeoutMs,
    renderTimeoutMs,
  }: {
    workspaceId: string;
    filePath: string;
    readTimeoutMs?: number;
    loadTimeoutMs?: number;
    renderTimeoutMs?: number;
  } = $props();
  onDestroy(store.runSaga(pdfPreviewSaga));
</script>

<PdfViewer {workspaceId} {filePath} {readTimeoutMs} {loadTimeoutMs} {renderTimeoutMs} />
