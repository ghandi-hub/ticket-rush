<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, ApiError } from '$lib/api';
  import { auth } from '$lib/stores/auth.svelte';
  import { formatIDR, formatDateTime } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  interface Reservation {
    id: string;
    status: string;
    totalAmount: number;
    expiresAt: string;
    eventId: string;
  }

  interface Order {
    id: string;
    orderNumber: string;
    status: 'PENDING_PAYMENT' | 'PAID' | 'CANCELLED' | 'REFUNDED' | 'EXPIRED';
    totalAmount: number;
    createdAt: string;
  }

  interface Ticket {
    id: string;
    ticketCode: string;
    status: string;
    eventTitle: string;
  }

  interface DashboardData {
    activeReservations: Reservation[];
    pendingOrders: Order[];
    recentTickets: Ticket[];
  }

  const query = createQuery<DashboardData, ApiError>({
    queryKey: ['dashboard'],
    queryFn: () => apiGet<DashboardData>('/dashboard'),
    retry: false,
    refetchInterval: 15_000
  });

  const data = $derived($query.data);
  const firstName = $derived(auth.currentUser?.fullName?.split(' ')[0] ?? 'Pengguna');
</script>

<main class="mx-auto w-full max-w-4xl px-4 py-10">
  <header class="mb-6 flex flex-col gap-2">
    <h1 class="font-display text-3xl font-bold text-ink">Halo, {firstName}</h1>
    <p class="text-sm text-ink/70">Ringkasan reservasi, pesanan, dan tiket terbaru.</p>
  </header>

  {#if $query.isLoading}
    <div class="flex flex-col gap-4">
      <Skeleton class="h-40 w-full" />
      <Skeleton class="h-40 w-full" />
    </div>
  {:else if $query.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$query.error?.message ?? 'Gagal memuat dashboard'}</p>
      <Button variant="outline" size="sm" onclick={() => $query.refetch()}>Coba Lagi</Button>
    </div>
  {:else if data}
    <div class="flex flex-col gap-8">
      <section aria-labelledby="res-heading" class="flex flex-col gap-3">
        <h2 id="res-heading" class="font-display text-xl font-bold">Reservasi Aktif</h2>
        {#if data.activeReservations.length === 0}
          <p class="text-sm text-ink/60">Tidak ada reservasi aktif.</p>
        {:else}
          {#each data.activeReservations as reservation (reservation.id)}
            <Card>
              <CardContent>
                <div class="flex flex-col gap-3 p-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <Badge variant="destructive">Reservasi Aktif</Badge>
                    <p class="mt-1 text-sm text-ink/70">
                      Berlaku sampai {formatDateTime(reservation.expiresAt)}
                    </p>
                  </div>
                  <div class="flex items-center gap-3">
                    <span class="font-display text-lg font-bold text-primary">
                      {formatIDR(reservation.totalAmount)}
                    </span>
                    <a href={`/checkout/${reservation.id}`}>
                      <Button size="sm">Lanjutkan</Button>
                    </a>
                  </div>
                </div>
              </CardContent>
            </Card>
          {/each}
        {/if}
      </section>

      <section aria-labelledby="orders-heading" class="flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h2 id="orders-heading" class="font-display text-xl font-bold">Pesanan Menunggu Pembayaran</h2>
          <a href="/orders" class="text-sm text-primary hover:underline">Semua pesanan</a>
        </div>
        {#if data.pendingOrders.length === 0}
          <p class="text-sm text-ink/60">Tidak ada pesanan tertunda.</p>
        {:else}
          {#each data.pendingOrders as order (order.id)}
            <Card>
              <CardContent>
                <div class="flex flex-col gap-3 p-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <span class="font-mono text-sm">{order.orderNumber}</span>
                    <p class="text-xs text-ink/50">{formatDateTime(order.createdAt)}</p>
                  </div>
                  <div class="flex items-center gap-3">
                    <span class="font-display text-lg font-bold text-primary">
                      {formatIDR(order.totalAmount)}
                    </span>
                    <a href={`/payment/${order.id}`}>
                      <Button size="sm">Bayar</Button>
                    </a>
                  </div>
                </div>
              </CardContent>
            </Card>
          {/each}
        {/if}
      </section>

      <section aria-labelledby="tickets-heading" class="flex flex-col gap-3">
        <div class="flex items-center justify-between">
          <h2 id="tickets-heading" class="font-display text-xl font-bold">Tiket Terbaru</h2>
          <a href="/tickets" class="text-sm text-primary hover:underline">Semua tiket</a>
        </div>
        {#if data.recentTickets.length === 0}
          <p class="text-sm text-ink/60">Belum ada tiket.</p>
        {:else}
          <ul class="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
            {#each data.recentTickets as ticket (ticket.id)}
              <li class="flex items-center justify-between gap-3 px-4 py-3">
                <div class="min-w-0">
                  <p class="truncate text-sm font-medium text-ink">{ticket.eventTitle}</p>
                  <p class="font-mono text-xs text-ink/60">{ticket.ticketCode}</p>
                </div>
                <a href={`/tickets/${ticket.id}`} class="shrink-0 text-sm text-primary hover:underline">
                  Detail
                </a>
              </li>
            {/each}
          </ul>
        {/if}
      </section>
    </div>
  {/if}
</main>
