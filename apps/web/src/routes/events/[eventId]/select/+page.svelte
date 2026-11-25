<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { apiGet, apiPost, ApiError } from '$lib/api';
  import { newIdempotencyKey } from '$lib/idempotency';
  import { formatIDR } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import { cn } from '$lib/utils/cn';

  const eventId = $derived(page.params.eventId as string);
  const queryClient = useQueryClient();

  interface Category {
    id: string;
    name: string;
    seatingType: 'SEATED' | 'GENERAL_ADMISSION';
    priceAmount: number;
    currency: string;
    availableQuantity: number;
    maxPerUser: number | null;
  }

  interface EventDetail {
    event: { id: string; title: string; status: string; maxTicketsPerUser: number | null };
    categories: Category[];
  }

  interface Seat {
    id: string;
    categoryId: string;
    section: string;
    rowLabel: string;
    seatNumber: number;
    label: string;
    status: 'AVAILABLE' | 'HELD' | 'SOLD' | 'BLOCKED';
  }

  let selectedCategoryId = $state<string | null>(null);
  let selectedSeatIds = $state<string[]>([]);
  let gaQuantity = $state(1);
  let errorMsg = $state('');
  let pending = $state(false);

  const eventQuery = createQuery<EventDetail, ApiError>({
    queryKey: ['event', eventId, 'select'],
    queryFn: () => apiGet<EventDetail>(`/events/${eventId}`)
  });

  const eventData = $derived($eventQuery.data);
  const eventTitle = $derived(eventData?.event.title ?? 'Event');
  const maxTickets = $derived(eventData?.event.maxTicketsPerUser ?? 10);

  const seatsQuery = createQuery<Seat[], ApiError>({
    queryKey: ['seats', eventId, selectedCategoryId],
    queryFn: () => {
      const suffix = selectedCategoryId ? `?categoryId=${selectedCategoryId}` : '';
      return apiGet<Seat[]>(`/events/${eventId}/seats${suffix}`);
    },
    enabled: !!selectedCategoryId
  });

  const seats = $derived($seatsQuery.data ?? []);
  const selectedCategory = $derived(
    eventData?.categories.find((c) => c.id === selectedCategoryId) ?? null
  );
  const isSeated = $derived(selectedCategory?.seatingType === 'SEATED');
  const selectedSeats = $derived(seats.filter((s) => selectedSeatIds.includes(s.id)));
  const totalAmount = $derived(
    selectedCategory
      ? selectedCategory.priceAmount * (isSeated ? selectedSeatIds.length : gaQuantity)
      : 0
  );
  const itemCount = $derived(isSeated ? selectedSeatIds.length : gaQuantity);
  const canSubmit = $derived(
    !!selectedCategory &&
      itemCount >= 1 &&
      itemCount <= maxTickets &&
      (!isSeated || selectedSeatIds.length >= 1)
  );

  function pickCategory(categoryId: string) {
    selectedCategoryId = categoryId;
    selectedSeatIds = [];
    gaQuantity = 1;
    errorMsg = '';
  }

  function toggleSeat(seat: Seat) {
    if (seat.status !== 'AVAILABLE') return;
    errorMsg = '';
    if (selectedSeatIds.includes(seat.id)) {
      selectedSeatIds = selectedSeatIds.filter((id) => id !== seat.id);
    } else if (selectedSeatIds.length < maxTickets) {
      selectedSeatIds = [...selectedSeatIds, seat.id];
    } else {
      errorMsg = `Maksimal ${maxTickets} tiket per pesanan`;
    }
  }

  async function reserve() {
    if (!selectedCategory) return;
    pending = true;
    errorMsg = '';
    try {
      const result = await apiPost<{ reservation: { id: string } }>(
        '/reservations',
        {
          eventId,
          items: [
            isSeated
              ? { categoryId: selectedCategory.id, seatIds: selectedSeatIds }
              : { categoryId: selectedCategory.id, quantity: gaQuantity }
          ]
        },
        newIdempotencyKey(),
        // Reservation creation requires the admission token when the event
        // runs a waiting room; it is stashed by the queue page.
        sessionStorage.getItem(`admission:${eventId}`) ?? undefined
      );
      await queryClient.invalidateQueries({ queryKey: ['seats', eventId] });
      goto(`/checkout/${result.reservation.id}`);
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal membuat reservasi';
      await queryClient.refetchQueries({ queryKey: ['seats', eventId] });
    } finally {
      pending = false;
    }
  }
</script>

<main class="mx-auto w-full max-w-4xl px-4 py-10">
  <header class="mb-6 flex flex-col gap-2">
    <h1 class="font-display text-3xl font-bold text-ink">Pilih Tiket</h1>
    <p class="text-sm text-ink/70">{eventTitle} · maksimal {maxTickets} tiket per pesanan</p>
  </header>

  {#if $eventQuery.isLoading}
    <Skeleton class="h-64 w-full" />
  {:else if $eventQuery.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$eventQuery.error?.message ?? 'Event tidak ditemukan'}</p>
      <a href={`/events/${eventId}`} class="text-sm font-medium text-primary hover:underline">
        Kembali ke detail event
      </a>
    </div>
  {:else if eventData}
    <div class="flex flex-col gap-6">
      <section aria-labelledby="cat-heading">
        <h2 id="cat-heading" class="mb-2 text-sm font-semibold uppercase tracking-wide text-ink/60">
          1. Pilih Kategori
        </h2>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {#each eventData.categories as category (category.id)}
            <button
              type="button"
              class={cn(
                'flex flex-col items-start gap-1 rounded-lg border p-4 text-left transition-colors',
                selectedCategoryId === category.id
                  ? 'border-primary bg-primary/10'
                  : 'border-border bg-surface hover:border-primary/50'
              )}
              onclick={() => pickCategory(category.id)}
              aria-pressed={selectedCategoryId === category.id}
            >
              <span class="font-semibold text-ink">{category.name}</span>
              <span class="font-display text-lg font-bold text-primary">
                {formatIDR(category.priceAmount)}
              </span>
              <span class="text-xs text-ink/60">
                {category.seatingType === 'SEATED' ? 'Kursi bernomor' : 'Gratis'}
                · sisa {category.availableQuantity}
              </span>
            </button>
          {/each}
        </div>
      </section>

      {#if selectedCategory}
        <section aria-labelledby="seat-heading">
          <h2 id="seat-heading" class="mb-2 text-sm font-semibold uppercase tracking-wide text-ink/60">
            2. {isSeated ? 'Pilih Kursi' : 'Jumlah Tiket'}
          </h2>

          {#if isSeated}
            {#if $seatsQuery.isLoading}
              <Skeleton class="h-48 w-full" />
            {:else if $seatsQuery.isError}
              <p class="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
                Gagal memuat denah kursi: {$seatsQuery.error.message}
              </p>
            {:else if seats.length === 0}
              <p class="text-sm text-ink/60">Kursi kategori ini belum tersedia.</p>
            {:else}
              <div
                class="grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8"
                role="group"
                aria-label="Denah kursi"
              >
                {#each seats as seat (seat.id)}
                  <button
                    type="button"
                    class={cn(
                      'flex h-12 flex-col items-center justify-center rounded-md border text-xs',
                      seat.status !== 'AVAILABLE' && 'cursor-not-allowed opacity-40',
                      seat.status === 'AVAILABLE' &&
                        selectedSeatIds.includes(seat.id) &&
                        'border-primary bg-primary text-white',
                      seat.status === 'AVAILABLE' &&
                        !selectedSeatIds.includes(seat.id) &&
                        'border-border bg-surface hover:border-primary/50'
                    )}
                    disabled={seat.status !== 'AVAILABLE'}
                    onclick={() => toggleSeat(seat)}
                    aria-pressed={selectedSeatIds.includes(seat.id)}
                    aria-label={`${seat.label}, ${seat.status === 'AVAILABLE' ? 'tersedia' : 'tidak tersedia'}`}
                  >
                    <span class="font-medium">{seat.label ?? seat.seatNumber}</span>
                    <span class="text-[10px] opacity-70">{seat.status === 'AVAILABLE' ? '' : seat.status}</span>
                  </button>
                {/each}
              </div>
              <p class="mt-2 text-xs text-ink/50">
                {selectedSeatIds.length} kursi dipilih · klik kursi untuk memilih/membatalkan
              </p>
            {/if}
          {:else}
            <div class="flex items-center gap-4">
              <Button variant="outline" size="sm" onclick={() => (gaQuantity = Math.max(1, gaQuantity - 1))} disabled={gaQuantity <= 1}>
                −
              </Button>
              <input
                type="number"
                class="h-10 w-20 rounded-md border border-border bg-surface text-center"
                min="1"
                max={Math.min(maxTickets, selectedCategory.availableQuantity)}
                bind:value={gaQuantity}
                aria-label="Jumlah tiket"
              />
              <Button
                variant="outline"
                size="sm"
                onclick={() => (gaQuantity = Math.min(maxTickets, selectedCategory.availableQuantity, gaQuantity + 1))}
                disabled={gaQuantity >= Math.min(maxTickets, selectedCategory.availableQuantity)}
              >
                +
              </Button>
            </div>
          {/if}
        </section>
      {/if}

      {#if selectedCategory}
        <Card>
          <CardContent>
            <div class="flex flex-col gap-3 p-2">
              <div class="flex items-center justify-between text-sm">
                <span class="text-ink/70">
                  {selectedCategory.name} × {itemCount}
                </span>
                <span>{formatIDR(totalAmount)}</span>
              </div>
              <div class="flex items-center justify-between border-t border-border pt-3">
                <span class="font-medium">Total</span>
                <span class="font-display text-xl font-bold text-primary">{formatIDR(totalAmount)}</span>
              </div>
              {#if errorMsg}
                <p class="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger" role="alert">
                  {errorMsg}
                </p>
              {/if}
              <Button size="lg" onclick={reserve} loading={pending} disabled={!canSubmit}>
                Kunci &amp; Lanjut ke Reservasi
              </Button>
              <p class="text-center text-xs text-ink/50">
                Kursi dikunci selama masa reservasi (15 menit) sebelum pembayaran.
              </p>
            </div>
          </CardContent>
        </Card>
      {/if}
    </div>
  {/if}
</main>
