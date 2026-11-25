<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { onMount } from 'svelte';
  import { apiGet, apiPost, apiDelete, ApiError } from '$lib/api';
  import { newIdempotencyKey } from '$lib/idempotency';
  import { formatIDR, formatDuration } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import { cn } from '$lib/utils/cn';

  const reservationId = $derived(page.params.reservationId as string);
  const queryClient = useQueryClient();

  interface ReservationItem {
    id: string;
    categoryId: string;
    seatId: string | null;
    quantity: number;
    subtotalAmount: number;
  }

  interface Reservation {
    id: string;
    eventId: string;
    status: string;
    totalAmount: number;
    currency: string;
    expiresAt: string;
    createdAt: string;
  }

  interface ReservationDetail {
    reservation: Reservation;
    items: ReservationItem[];
    remainingSeconds: number;
  }

  let now = $state(Date.now());
  let errorMsg = $state('');
  let pending = $state(false);

  const query = createQuery<ReservationDetail, ApiError>({
    queryKey: ['reservation', reservationId],
    queryFn: () => apiGet<ReservationDetail>(`/reservations/${reservationId}`),
    retry: false,
    refetchInterval: 15_000
  });

  const data = $derived($query.data);
  const reservation = $derived(data?.reservation);
  const items = $derived(data?.items ?? []);
  const remaining = $derived(
    reservation ? Math.max(0, Math.floor((new Date(reservation.expiresAt).getTime() - now) / 1000)) : 0
  );
  const isExpired = $derived(
    reservation !== undefined && (remaining <= 0 || reservation.status !== 'ACTIVE')
  );
  const urgent = $derived(remaining > 0 && remaining < 120);

  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  async function checkout() {
    pending = true;
    errorMsg = '';
    try {
      const result = await apiPost<{ order: { id: string } }>(
        '/orders/checkout',
        { reservationId },
        newIdempotencyKey()
      );
      await queryClient.invalidateQueries({ queryKey: ['reservation', reservationId] });
      goto(`/payment/${result.order.id}`);
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal membuat order';
    } finally {
      pending = false;
    }
  }

  async function cancel() {
    pending = true;
    errorMsg = '';
    try {
      await apiDelete(`/reservations/${reservationId}`);
      await queryClient.invalidateQueries({ queryKey: ['reservation', reservationId] });
      goto(`/events/${reservation?.eventId ?? ''}`);
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal membatalkan reservasi';
    } finally {
      pending = false;
    }
  }
</script>

<main class="mx-auto w-full max-w-3xl px-4 py-10">
  {#if $query.isLoading}
    <div class="flex flex-col gap-4">
      <Skeleton class="h-9 w-1/2" />
      <Skeleton class="h-48 w-full" />
    </div>
  {:else if $query.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$query.error?.message ?? 'Reservasi tidak ditemukan'}</p>
      <a href="/events" class="text-sm font-medium text-primary hover:underline">
        Kembali ke daftar event
      </a>
    </div>
  {:else if reservation}
    <div class="flex flex-col gap-6">
      <header class="flex flex-col gap-2">
        <h1 class="font-display text-3xl font-bold text-ink">Konfirmasi Reservasi</h1>
        <p class="text-sm text-ink/70">Periksa rincian tiket sebelum melanjutkan ke pembayaran.</p>
      </header>

      {#if isExpired}
        <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-5">
          <h2 class="font-display text-lg font-bold text-danger">Waktu reservasi habis</h2>
          <p class="text-sm text-ink/80">Kursi sudah dilepaskan kembali ke stok.</p>
          <a
            href={`/events/${reservation.eventId}`}
            class="text-sm font-medium text-primary hover:underline"
          >
            Kembali ke event dan pilih ulang
          </a>
        </div>
      {:else}
        <div
          class={cn(
            'flex items-center justify-between rounded-lg border p-4',
            urgent ? 'border-danger/40 bg-danger/10' : 'border-border bg-surface'
          )}
        >
          <span class="text-sm text-ink/70">Sisa waktu reservasi</span>
          <span
            class={cn('font-display text-2xl font-bold', urgent ? 'text-danger' : 'text-ink')}
            aria-live="polite"
          >
            {formatDuration(remaining)}
          </span>
        </div>

        <Card>
          <CardContent>
            <div class="flex flex-col gap-4 p-2">
              <h2 class="font-display text-lg font-bold">Rincian Tiket</h2>
              <ul class="flex flex-col divide-y divide-border">
                {#each items as item (item.id)}
                  <li class="flex items-center justify-between py-3 text-sm">
                    <span class="text-ink/80">
                      {item.quantity} × tiket
                      {#if item.seatId}<span class="text-ink/50">(kursi terkunci)</span>{/if}
                    </span>
                    <span class="font-medium">{formatIDR(item.subtotalAmount)}</span>
                  </li>
                {/each}
              </ul>
              <div class="flex items-center justify-between border-t-2 border-ink/10 pt-3">
                <span class="font-medium">Total</span>
                <span class="font-display text-2xl font-bold text-primary">
                  {formatIDR(reservation.totalAmount)}
                </span>
              </div>
            </div>
          </CardContent>
        </Card>

        {#if errorMsg}
          <p class="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
            {errorMsg}
          </p>
        {/if}

        <div class="flex flex-col gap-3 sm:flex-row-reverse">
          <Button size="lg" onclick={checkout} loading={pending} class="sm:flex-1">
            Lanjut ke Simulasi Pembayaran
          </Button>
          <Button variant="outline" size="lg" onclick={cancel} disabled={pending}>
            Batalkan Reservasi
          </Button>
        </div>
      {/if}
    </div>
  {/if}
</main>
