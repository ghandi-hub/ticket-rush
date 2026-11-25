<script lang="ts">
  import { goto } from '$app/navigation';
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, ApiError } from '$lib/api';
  import { formatDateTime } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  interface EventRow {
    id: string;
    title: string;
    slug: string;
    status: string;
    venueName: string;
    eventStartAt: string;
    waitingRoomEnabled: boolean;
  }

  interface EventsResponse {
    events: EventRow[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }

  const query = createQuery<EventsResponse, ApiError>({
    queryKey: ['admin', 'events'],
    queryFn: () => apiGet<EventsResponse>('/admin/events?limit=50&sortBy=created_at&sortOrder=desc')
  });

  const data = $derived($query.data);
  const events = $derived(data?.events ?? []);
  const totalPages = $derived(data?.pagination.totalPages ?? 1);
  const page = $derived(data?.pagination.page ?? 1);

  const STATUS_VARIANT: Record<string, 'success' | 'default' | 'destructive' | 'outline' | 'secondary'> = {
    DRAFT: 'secondary',
    PUBLISHED: 'outline',
    QUEUE_OPEN: 'default',
    ON_SALE: 'success',
    SOLD_OUT: 'destructive',
    CLOSED: 'destructive',
    CANCELLED: 'destructive'
  };
</script>

<main class="mx-auto w-full max-w-6xl px-4 py-10">
  <header class="mb-6 flex flex-wrap items-end justify-between gap-3">
    <div class="flex flex-col gap-2">
      <h1 class="font-display text-3xl font-bold text-ink">Kelola Event</h1>
      <p class="text-sm text-ink/70">
        Daftar event terpublikasi. Klik event untuk edit, transisi status, kategori, dan kursi.
      </p>
    </div>
    <Button onclick={() => goto('/admin/events/new')}>Buat Event Baru</Button>
  </header>

  {#if $query.isLoading}
    <Skeleton class="h-64 w-full" />
  {:else if $query.isError}
    <div class="rounded-lg border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
      {$query.error?.message ?? 'Gagal memuat event'}
    </div>
  {:else if events.length === 0}
    <p class="text-sm text-ink/60">Belum ada event.</p>
  {:else}
    <div class="overflow-x-auto rounded-lg border border-border">
      <table class="w-full text-sm">
        <thead class="bg-surface text-left text-xs uppercase tracking-wide text-ink/60">
          <tr>
            <th class="px-4 py-2">Event</th>
            <th class="px-4 py-2">Status</th>
            <th class="px-4 py-2">Venue</th>
            <th class="px-4 py-2">Mulai</th>
            <th class="px-4 py-2">Waiting Room</th>
            <th class="px-4 py-2"></th>
          </tr>
        </thead>
        <tbody class="divide-y divide-border">
          {#each events as event (event.id)}
            <tr>
              <td class="px-4 py-3">
                <span class="font-medium text-ink">{event.title}</span>
                <span class="block font-mono text-xs text-ink/50">{event.slug}</span>
              </td>
              <td class="px-4 py-3">
                <Badge variant={STATUS_VARIANT[event.status] ?? 'outline'}>{event.status}</Badge>
              </td>
              <td class="px-4 py-3 text-ink/70">{event.venueName}</td>
              <td class="whitespace-nowrap px-4 py-3 text-xs text-ink/60">
                {formatDateTime(event.eventStartAt)}
              </td>
              <td class="px-4 py-3 text-xs">
                {event.waitingRoomEnabled ? 'Aktif' : 'Nonaktif'}
              </td>
              <td class="px-4 py-3 text-right">
                <a href={`/admin/events/${event.id}`} class="text-sm text-primary hover:underline">
                  Kelola
                </a>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>

    {#if totalPages > 1}
      <p class="mt-3 text-center text-sm text-ink/60">Halaman {page} dari {totalPages}</p>
    {/if}
  {/if}
</main>
