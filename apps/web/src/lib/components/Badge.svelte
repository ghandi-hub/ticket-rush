<script lang="ts">
  import { cn } from '$lib/utils/cn';
  import type { Snippet } from 'svelte';

  interface Props {
    variant?: 'default' | 'secondary' | 'success' | 'destructive' | 'outline';
    class?: string;
    children?: Snippet;
  }

  let { variant = 'default', class: className, children }: Props = $props();

  const variants = {
    default: 'bg-primary text-white',
    secondary: 'bg-border text-ink',
    success: 'bg-success text-white',
    destructive: 'bg-danger text-white',
    outline: 'border border-border text-ink'
  };
</script>

<span
  class={cn(
    'inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium',
    variants[variant],
    className
  )}
>
  {@render children?.()}
</span>
