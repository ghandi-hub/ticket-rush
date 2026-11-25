<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, ApiError } from '$lib/api';
  import Badge from '$lib/components/Badge.svelte';
  import Button from '$lib/components/Button.svelte';
  import EventCard, { type EventSummary } from '$lib/components/EventCard.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  interface EventsResponse {
    events: EventSummary[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }

  const features = [
    {
      number: '01',
      title: 'FIFO Waiting Room',
      description: 'Antrean adil, siapa duluan yang klik dia duluan dilayani.'
    },
    {
      number: '02',
      title: 'Zero Overselling',
      description: 'Kursi terkunci real-time, tidak ada tiket terjual ganda.'
    },
    {
      number: '03',
      title: 'Instant E-Ticket',
      description: 'QR code langsung di ponselmu begitu pembayaran berhasil.'
    }
  ];

  const featuredQuery = createQuery<EventsResponse, ApiError>({
    queryKey: ['events', 'featured'],
    queryFn: () => apiGet<EventsResponse>('/events?limit=6')
  });
  const featured = $derived($featuredQuery);
</script>

<main class="mx-auto flex w-full max-w-6xl flex-col gap-16 px-4 py-12">
  <section class="flex flex-col items-start gap-5">
    <Badge variant="secondary">Mode Simulasi</Badge>
    <h1 class="font-display max-w-3xl text-4xl font-bold text-ink sm:text-5xl">
      Tiket event favoritmu, tanpa rebutan.
    </h1>
    <p class="max-w-xl text-lg text-ink/70">
      Beli tiket event dengan antrean yang adil dan proses checkout yang cepat. Tanpa drama,
      tanpa bot.
    </p>
    <a href="/events">
      <Button>Jelajahi Event</Button>
    </a>
  </section>

  <section class="flex flex-col gap-8">
    <h2 class="sr-only">Keunggulan</h2>
    {#each features as feature (feature.number)}
      <div class="flex items-start gap-6">
        <span class="font-display text-3xl font-bold text-primary sm:text-4xl">
          {feature.number}
        </span>
        <div class="flex flex-col gap-1">
          <h3 class="font-display text-xl font-semibold text-ink">{feature.title}</h3>
          <p class="text-ink/70">{feature.description}</p>
        </div>
      </div>
    {/each}
  </section>

  <section class="flex flex-col gap-6">
    <h2 class="font-display text-2xl font-bold text-ink">Event Pilihan</h2>

    {#if featured.isLoading}
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {#each Array(6) as _, i (i)}
          <Skeleton class="aspect-[4/5] w-full" />
        {/each}
      </div>
    {:else if featured.isError}
      <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
        <p class="text-sm text-danger">
          Gagal memuat event: {featured.error?.message ?? 'Terjadi kesalahan'}
        </p>
        <Button variant="outline" size="sm" onclick={() => featured.refetch()}>Coba Lagi</Button>
      </div>
    {:else if featured.data && featured.data.events.length === 0}
      <p class="text-ink/70">Belum ada event tersedia</p>
    {:else if featured.data}
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {#each featured.data.events as event (event.id)}
          <EventCard {event} />
        {/each}
      </div>
    {/if}
  </section>
</main>
