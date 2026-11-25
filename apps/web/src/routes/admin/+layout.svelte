<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { auth } from '$lib/stores/auth.svelte';
  import type { Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  $effect(() => {
    if (auth.loading) return;
    if (!auth.currentUser) {
      goto(`/login?redirect=${encodeURIComponent(page.url.pathname)}`);
    } else if (auth.currentUser.role !== 'ADMIN') {
      goto('/');
    }
  });
</script>

{#if auth.loading || !auth.currentUser || auth.currentUser.role !== 'ADMIN'}
  <main class="mx-auto w-full max-w-6xl px-4 py-16 text-center">
    <p class="text-sm text-ink/60">Memeriksa akses admin...</p>
  </main>
{:else}
  {@render children?.()}
{/if}
