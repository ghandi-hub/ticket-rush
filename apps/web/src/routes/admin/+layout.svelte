<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { auth } from '$lib/stores/auth.svelte';
  import { onMount, type Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  // A hard reload starts with currentUser === null; wait for the session check
  // before deciding, or the guard bounces a valid admin to /login.
  onMount(() => {
    if (!auth.initialized && !auth.loading) {
      void auth.fetchMe().catch(() => {
        // Anonymous visitors are handled by the guard below.
      });
    }
  });

  $effect(() => {
    if (!auth.initialized) return;
    if (!auth.currentUser) {
      goto(`/login?redirect=${encodeURIComponent(page.url.pathname)}`);
    } else if (auth.currentUser.role !== 'ADMIN') {
      goto('/');
    }
  });
</script>

{#if !auth.initialized || !auth.currentUser || auth.currentUser.role !== 'ADMIN'}
  <main class="mx-auto w-full max-w-6xl px-4 py-16 text-center">
    <p class="text-sm text-ink/60">Memeriksa akses admin...</p>
  </main>
{:else}
  {@render children?.()}
{/if}
