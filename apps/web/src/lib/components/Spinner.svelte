<script lang="ts">
  import { cn } from '$lib/utils/cn';

  interface Props {
    size?: number;
    class?: string;
  }

  let { size = 20, class: className }: Props = $props();
</script>

<span
  role="status"
  aria-label="Memuat"
  class={cn('inline-block animate-spin rounded-full border-2 border-primary border-t-transparent', className)}
  style="width: {size}px; height: {size}px;"
></span>
