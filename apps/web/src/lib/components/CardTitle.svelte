<script lang="ts">
  import { cn } from '$lib/utils/cn';
  import type { Snippet } from 'svelte';

  interface Props {
    class?: string;
    children?: Snippet;
  }

  let { class: className, children }: Props = $props();
</script>

<h3 class={cn('font-display text-lg font-semibold', className)}>
  {@render children?.()}
</h3>
