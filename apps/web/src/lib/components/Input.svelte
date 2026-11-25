<script lang="ts">
  import { cn } from '$lib/utils/cn';

  interface Props {
    label?: string;
    error?: string;
    type?: string;
    placeholder?: string;
    value: string;
    id?: string;
    class?: string;
    name?: string;
  }

  let { label, error, type = 'text', placeholder, value = $bindable(), id, class: className, name }: Props = $props();

  const inputId = $derived(id ?? name ?? label?.replace(/\s+/g, '-').toLowerCase());
</script>

<div class={cn('flex flex-col gap-1.5', className)}>
  {#if label}
    <label for={inputId} class="text-sm font-medium">{label}</label>
  {/if}
  <input
    id={inputId}
    {name}
    {type}
    {placeholder}
    bind:value
    aria-invalid={error ? 'true' : undefined}
    class={cn(
      'h-10 rounded-lg border bg-surface px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary',
      error ? 'border-danger' : 'border-border'
    )}
  />
  {#if error}
    <p class="text-sm text-danger">{error}</p>
  {/if}
</div>
