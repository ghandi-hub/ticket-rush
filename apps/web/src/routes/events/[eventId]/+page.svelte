<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { apiGet, ApiError } from '$lib/api';
  import Badge from '$lib/components/Badge.svelte';
  import Button from '$lib/components/Button.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import { auth } from '$lib/stores/auth.svelte';
  import {
    formatDateTime,
    formatDuration,
    formatIDR,
    secondsUntil
  } from '$lib/utils/format';

  const eventId = $derived(page.params.eventId ?? '');

  interface EventCategory {
    id: string;
    name: string;
    description: string | null;
    seatingType: 'SEATED' | 'GENERAL_ADMISSION';
    priceAmount: number;
    currency: string;
    totalQuantity: number;
    availableQuantity: number;
    maxPerUser: number | null;
  }

  interface EventDetail {
    event: {
      id: string;
      slug: string;
      title: string;
      description: string | null;
      venueName: string;
      venueAddress: string | null;
      bannerUrl: string | null;
      eventStartAt: string;
      eventEndAt: string;
      queueOpenAt: string | null;
      saleStartAt: string | null;
      saleEndAt: string | null;
      status: string;
      waitingRoomEnabled: boolean;
      maxTicketsPerUser: number | null;
    };
    categories: EventCategory[];
  }

  const query = createQuery<EventDetail, ApiError>({
    queryKey: ['event', eventId],
    queryFn: () => apiGet<EventDetail>(`/events/${eventId}`),
    enabled: !!eventId
  });
  const data = $derived($query);
  const detail = $derived(data.data);

  const initial = $derived(detail ? detail.event.title.charAt(0).toUpperCase() : '');

  const targetIso = $derived.by(() => {
    const ev = detail?.event;
    if (!ev) return null;
    if (ev.queueOpenAt && Date.now() < new Date(ev.queueOpenAt).getTime()) return ev.queueOpenAt;
    if (ev.saleStartAt && Date.now() < new Date(ev.saleStartAt).getTime()) return ev.saleStartAt;
    return null;
  });

  let remaining = $state(0);

  $effect(() => {
    const iso = targetIso;
    if (!iso) {
      remaining = 0;
      return;
    }
    const tick = () => (remaining = Math.max(0, secondsUntil(iso)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  });

  const countdownText = $derived.by(() => {
    if (!targetIso) {
      const ev = detail?.event;
      if (!ev) return '';
      if (ev.status === 'QUEUE_OPEN') return 'Antrean sudah dibuka';
      if (ev.status === 'ON_SALE' || ev.status === 'SOLD_OUT') return 'Penjualan sedang berlangsung';
      return 'Penjualan akan segera dibuka';
    }
    return `Antrean dibuka dalam ${formatDuration(remaining)}`;
  });

  const lowestPrice = $derived.by(() => {
    const cats = detail?.categories ?? [];
    if (cats.length === 0) return null;
    return Math.min(...cats.map((c) => c.priceAmount));
  });

  const notFound = $derived(data.isError && data.error?.statusCode === 404);

  function handleCta() {
    const ev = detail?.event;
    if (!ev) return;
    if (!auth.isLoggedIn) {
      goto(`/login?redirect=/events/${eventId}`);
    } else if (ev.waitingRoomEnabled) {
      goto(`/events/${eventId}/queue`);
    } else {
      goto(`/events/${eventId}/select`);
    }
  }
</script>

<main class="mx-auto flex w-full max-w-6xl flex-col gap-8 px-4 py-12">
  <a href="/events" class="text-sm font-medium text-primary hover:underline">
    &larr; Kembali ke daftar event
  </a>

  {#if data.isLoading}
    <div class="flex flex-col gap-4">
      <Skeleton class="aspect-video w-full" />
      <Skeleton class="h-10 w-2/3" />
      <Skeleton class="h-5 w-1/2" />
      <Skeleton class="h-40 w-full" />
    </div>
  {:else if notFound}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">Event tidak ditemukan</p>
      <Button variant="outline" size="sm" onclick={() => goto('/events')}>Kembali ke daftar event</Button>
    </div>
  {:else if data.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">
        Gagal memuat event: {data.error?.message ?? 'Terjadi kesalahan'}
      </p>
      <Button variant="outline" size="sm" onclick={() => data.refetch()}>Coba Lagi</Button>
    </div>
  {:else if detail}
    <div class="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_320px]">
      <div class="flex flex-col gap-5">
        {#if detail.event.bannerUrl}
          <img
            src={detail.event.bannerUrl}
            alt={detail.event.title}
            class="aspect-video w-full rounded-lg object-cover"
          />
        {:else}
          <div class="flex aspect-video w-full items-center justify-center rounded-lg bg-primary/10">
            <span class="font-display text-7xl font-bold text-primary">{initial}</span>
          </div>
        {/if}

        <div class="flex flex-col gap-2">
          <Badge variant="secondary" class="w-fit">{detail.event.status}</Badge>
          <h1 class="font-display text-4xl font-bold text-ink">{detail.event.title}</h1>
          <p class="text-ink/70">
            {detail.event.venueName}{detail.event.venueAddress ? ` · ${detail.event.venueAddress}` : ''}
          </p>
          <p class="text-sm text-ink/70">
            {formatDateTime(detail.event.eventStartAt)} &ndash; {formatDateTime(detail.event.eventEndAt)}
          </p>
        </div>

        <p
          class="font-display text-lg font-semibold text-accent"
          aria-live="polite"
        >
          {countdownText}
        </p>

        {#if detail.event.description}
          <p class="whitespace-pre-line text-sm leading-relaxed text-ink/80">{detail.event.description}</p>
        {/if}

        <section class="flex flex-col gap-3">
          <h2 class="font-display text-xl font-semibold text-ink">Kategori Tiket</h2>
          <div class="overflow-x-auto rounded-lg border border-border">
            <table class="w-full min-w-[480px] text-left text-sm">
              <thead class="border-b border-border bg-base text-ink/70">
                <tr>
                  <th class="px-4 py-2.5 font-medium">Kategori</th>
                  <th class="px-4 py-2.5 font-medium">Jenis</th>
                  <th class="px-4 py-2.5 font-medium">Harga</th>
                  <th class="px-4 py-2.5 font-medium">Sisa Kuota</th>
                </tr>
              </thead>
              <tbody>
                {#each detail.categories as cat (cat.id)}
                  <tr class="border-b border-border last:border-b-0">
                    <td class="px-4 py-2.5 font-medium text-ink">{cat.name}</td>
                    <td class="px-4 py-2.5 text-ink/70">
                      {cat.seatingType === 'SEATED' ? 'Duduk' : 'Bebas'}
                    </td>
                    <td class="px-4 py-2.5 text-ink">{formatIDR(cat.priceAmount)}</td>
                    <td class="px-4 py-2.5 text-ink/70">{cat.availableQuantity} tiket</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <aside class="sticky top-20 hidden self-start lg:block">
        <div class="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-sm">
          <div class="flex flex-col gap-1">
            <span class="text-sm text-ink/70">Mulai dari</span>
            {#if lowestPrice !== null}
              <span class="font-display text-3xl font-bold text-ink">{formatIDR(lowestPrice)}</span>
            {:else}
              <span class="font-display text-xl text-ink/70">Harga belum tersedia</span>
            {/if}
          </div>
          <Button size="lg" class="w-full" onclick={handleCta}>
            {detail.event.waitingRoomEnabled ? 'Masuk Antrean' : 'Beli Tiket'}
          </Button>
        </div>
      </aside>
    </div>

    <div
      class="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-4 border-t border-border bg-surface p-4 shadow-md lg:hidden"
    >
      <div class="flex flex-col">
        <span class="text-xs text-ink/70">Mulai dari</span>
        {#if lowestPrice !== null}
          <span class="font-display text-lg font-bold text-ink">{formatIDR(lowestPrice)}</span>
        {:else}
          <span class="text-sm text-ink/70">Harga belum tersedia</span>
        {/if}
      </div>
      <Button onclick={handleCta}>
        {detail.event.waitingRoomEnabled ? 'Masuk Antrean' : 'Beli Tiket'}
      </Button>
    </div>
  {/if}
</main>
