<script lang="ts" module>
  import { definePreview } from '$lib/component-catalog/preview-definition';

  export const RENDER_ERROR_MESSAGE = "Cannot read properties of undefined (reading 'os')";

  export const preview = definePreview<Record<string, never>>({
    id: 'sandbox-render-error',
    title: 'Preview that throws during render',
    defaultState: 'default',
    states: { default: { props: {} } },
  });
</script>

<script lang="ts">
  throw new TypeError(RENDER_ERROR_MESSAGE);
</script>
