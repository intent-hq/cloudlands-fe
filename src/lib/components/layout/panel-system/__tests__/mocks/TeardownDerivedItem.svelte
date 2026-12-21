<script lang="ts">
  let {
    id,
    version,
    onTeardownRead,
  }: {
    id: string;
    version: number;
    onTeardownRead: (value: number) => void;
  } = $props();

  const doubled = $derived(version * 2);

  $effect(() => {
    void id;
    return () => {
      onTeardownRead(doubled);
    };
  });
</script>

<div data-testid="teardown-item" data-item-id={id}>{id}:{doubled}</div>
