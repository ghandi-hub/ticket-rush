<script lang="ts">
  import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import '../app.css';
  import type { Snippet } from 'svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import NotificationBell from '$lib/components/NotificationBell.svelte';

  let { children }: { children: Snippet } = $props();

  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: 1,
        refetchOnWindowFocus: false
      }
    }
  });

  onMount(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // SW registration failure is non-fatal; app works without offline cache.
      });
    }
    if (!auth.currentUser) {
      void auth.fetchMe().catch(() => {
        // Anonymous visitors are expected here; a failed /auth/me is not an error state.
      });
    }
  });

  async function logout() {
    await auth.logout().catch(() => {});
    await queryClient.clear();
    goto('/');
  }
</script>

<QueryClientProvider client={queryClient}>
  <div class="min-h-screen bg-base">
    <header class="sticky top-0 z-40 border-b border-border bg-surface">
      <div class="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-4 px-4">
        <a href="/" class="font-display text-xl font-bold tracking-tight text-ink">
          TicketRush
        </a>

        <nav class="flex items-center gap-1 text-sm" aria-label="Navigasi utama">
          <a
            href="/events"
            class="rounded-md px-3 py-2 text-ink/80 hover:bg-base hover:text-ink"
            aria-current={page.url.pathname.startsWith('/events') ? 'page' : undefined}
          >
            Events
          </a>
          {#if auth.currentUser}
            <a
              href="/dashboard"
              class="rounded-md px-3 py-2 text-ink/80 hover:bg-base hover:text-ink"
              aria-current={String(page.url.pathname) === '/dashboard' ? 'page' : undefined}
            >
              Dashboard
            </a>
            <a href="/tickets" class="rounded-md px-3 py-2 text-ink/80 hover:bg-base hover:text-ink">
              Tiket Saya
            </a>
            {#if auth.currentUser}
              <NotificationBell />
            {/if}
          {/if}
        </nav>

        <div class="flex items-center gap-3 text-sm">
          {#if auth.currentUser}
            <span class="hidden max-w-40 truncate text-ink/60 sm:inline">
              {auth.currentUser.email}
            </span>
            {#if auth.currentUser.role === 'ADMIN'}
              <a
                href="/admin"
                class="rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10"
              >
                Admin
              </a>
            {/if}
            <button
              type="button"
              class="rounded-md border border-border px-3 py-1.5 text-ink hover:bg-base"
              onclick={logout}
            >
              Keluar
            </button>
          {:else}
            <a href="/login" class="rounded-md px-3 py-1.5 text-ink hover:bg-base">Masuk</a>
            <a
              href="/register"
              class="rounded-md bg-primary px-3 py-1.5 text-white hover:bg-primary-hover"
            >
              Daftar
            </a>
          {/if}
        </div>
      </div>
    </header>

    <main class="min-h-[calc(100vh-4rem)]">
      {@render children?.()}
    </main>
  </div>
</QueryClientProvider>
