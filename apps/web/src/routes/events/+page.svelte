<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, ApiError } from '$lib/api';
  import Badge from '$lib/components/Badge.svelte';
  import Button from '$lib/components/Button.svelte';
  import EventCard, { type EventSummary } from '$lib/components/EventCard.svelte';
  import Input from '$lib/components/Input.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  interface EventsResponse {
    events: EventSummary[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }

  const statusFilters = ['ALL', 'ON_SALE', 'QUEUE_OPEN', 'PUBLISHED', 'SOLD_OUT'] as const;
  type StatusFilter = (typeof statusFilters)[number];

  let search = $state('');
  let debouncedSearch = $state('');
  let statusFilter = $state<StatusFilter>('ALL');
  let page = $state(1);

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  $effect(() => {
    const value = search;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debouncedSearch = value;
      page = 1;
    }, 300);
    return () => clearTimeout(debounceTimer);
  });

  function buildQueryString(): string {
    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('limit', '9');
    if (debouncedSearch.trim()) params.set('q', debouncedSearch.trim());
    if (statusFilter !== 'ALL') params.set('status', statusFilter);
    return params.toString();
  }

  const eventsQuery = createQuery<EventsResponse, ApiError>({
    queryKey: ['events', page, debouncedSearch, statusFilter],
    queryFn: () => apiGet<EventsResponse>(`/events?${buildQueryString()}`)
  });
  const events = $derived($eventsQuery);

  function resetFilters() {
    search = '';
    debouncedSearch = '';
    statusFilter = 'ALL';
    page = 1;
  }
</script>

<main class="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-12">
  <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
    <h1 class="font-display text-3xl font-bold text-ink">Jelajahi Event</h1>
    <Input
      placeholder="Cari event..."
      bind:value={search}
      class="sm:w-72"
      label="Cari event"
    />
  </div>

  <div class="flex flex-wrap gap-2" role="group" aria-label="Filter status event">
    {#each statusFilters as filter (filter)}
      <button
        type="button"
        class="rounded-md px-3 py-1.5 text-sm font-medium transition-colors {statusFilter === filter
          ? 'bg-primary text-white'
          : 'border border-border bg-surface text-ink hover:bg-base'}"
        onclick={() => {
          statusFilter = filter;
          page = 1;
        }}
      >
        {filter}
      </button>
    {/each}
  </div>

  {#if events.isLoading}
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {#each Array(9) as _, i (i)}
        <Skeleton class="aspect-[4/5] w-full" />
      {/each}
    </div>
  {:else if events.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">
        Gagal memuat event: {events.error?.message ?? 'Terjadi kesalahan'}
      </p>
      <Button variant="outline" size="sm" onclick={() => events.refetch()}>Coba Lagi</Button>
    </div>
  {:else if events.data && events.data.events.length === 0}
    <div class="flex flex-col items-start gap-3">
      <p class="text-ink/70">Tidak ada event yang cocok dengan pencarian</p>
      <Button variant="outline" size="sm" onclick={resetFilters}>Reset Filter</Button>
    </div>
  {:else if events.data}
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {#each events.data.events as event (event.id)}
        <EventCard {event} />
      {/each}
    </div>

    <div class="flex items-center justify-center gap-4">
      <Button
        variant="outline"
        size="sm"
        disabled={page <= 1 || events.isFetching}
        onclick={() => (page = Math.max(1, page - 1))}
      >
        Sebelumnya
      </Button>
      <span class="text-sm text-ink/70">
        Halaman {events.data.pagination.page}
        dari {events.data.pagination.totalPages}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={page >= events.data.pagination.totalPages || events.isFetching}
        onclick={() => (page = page + 1)}
      >
        Berikutnya
      </Button>
    </div>
  {/if}
</main>
