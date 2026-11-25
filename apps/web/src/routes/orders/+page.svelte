<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, ApiError } from '$lib/api';
  import { formatIDR, formatDateTime } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  interface Order {
    id: string;
    orderNumber: string;
    eventId: string;
    status: 'PENDING_PAYMENT' | 'PAID' | 'CANCELLED' | 'REFUNDED' | 'EXPIRED';
    totalAmount: number;
    currency: string;
    createdAt: string;
  }

  interface OrdersResponse {
    orders: Order[];
    page: number;
    limit: number;
    total: number;
  }

  const STATUS_VARIANT: Record<Order['status'], 'success' | 'default' | 'destructive' | 'outline'> = {
    PENDING_PAYMENT: 'default',
    PAID: 'success',
    CANCELLED: 'destructive',
    REFUNDED: 'outline',
    EXPIRED: 'destructive'
  };

  let page = $state(1);
  const LIMIT = 10;

  const query = createQuery<OrdersResponse, ApiError>({
    queryKey: ['orders', page],
    queryFn: () => apiGet<OrdersResponse>(`/orders?page=${page}&limit=${LIMIT}`)
  });

  const data = $derived($query.data);
  const orders = $derived(data?.orders ?? []);
  const totalPages = $derived(data ? Math.max(1, Math.ceil(data.total / LIMIT)) : 1);
</script>

<main class="mx-auto w-full max-w-4xl px-4 py-10">
  <header class="mb-6 flex flex-col gap-2">
    <h1 class="font-display text-3xl font-bold text-ink">Pesanan Saya</h1>
    <p class="text-sm text-ink/70">Riwayat semua pemesanan tiket.</p>
  </header>

  {#if $query.isLoading}
    <div class="flex flex-col gap-4">
      {#each Array(3) as _, i (i)}
        <Skeleton class="h-24 w-full" />
      {/each}
    </div>
  {:else if $query.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$query.error?.message ?? 'Gagal memuat pesanan'}</p>
      <Button variant="outline" size="sm" onclick={() => $query.refetch()}>Coba Lagi</Button>
    </div>
  {:else if orders.length === 0}
    <Card>
      <CardContent>
        <div class="flex flex-col items-center gap-3 py-10 text-center">
          <p class="font-display text-lg font-bold text-ink">Belum ada pesanan</p>
          <p class="text-sm text-ink/70">Pesan tiket pertamamu untuk melihat riwayat di sini.</p>
          <a href="/events" class="text-sm font-medium text-primary hover:underline">
            Jelajahi event
          </a>
        </div>
      </CardContent>
    </Card>
  {:else}
    <div class="flex flex-col gap-3">
      {#each orders as order (order.id)}
        <Card>
          <CardContent>
            <div class="flex flex-col gap-3 p-2 sm:flex-row sm:items-center sm:justify-between">
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <span class="font-mono text-sm font-medium text-ink">{order.orderNumber}</span>
                  <Badge variant={STATUS_VARIANT[order.status]}>{order.status}</Badge>
                </div>
                <p class="mt-1 text-sm text-ink/60">
                  {formatDateTime(order.createdAt)}
                </p>
              </div>
              <div class="flex items-center gap-4">
                <span class="font-display text-lg font-bold text-primary">
                  {formatIDR(order.totalAmount)}
                </span>
                {#if order.status === 'PENDING_PAYMENT'}
                  <a href={`/payment/${order.id}`} class="shrink-0">
                    <Button size="sm">Lanjut Bayar</Button>
                  </a>
                {:else if order.status === 'PAID'}
                  <a href={`/tickets?orderId=${order.id}`} class="shrink-0">
                    <Button variant="outline" size="sm">Lihat Tiket</Button>
                  </a>
                {/if}
              </div>
            </div>
          </CardContent>
        </Card>
      {/each}
    </div>

    {#if totalPages > 1}
      <nav class="mt-6 flex items-center justify-center gap-2" aria-label="Halaman pesanan">
        <Button variant="outline" size="sm" disabled={page <= 1} onclick={() => (page -= 1)}>
          Sebelumnya
        </Button>
        <span class="px-2 text-sm text-ink/60">{page} / {totalPages}</span>
        <Button variant="outline" size="sm" disabled={page >= totalPages} onclick={() => (page += 1)}>
          Berikutnya
        </Button>
      </nav>
    {/if}
  {/if}
</main>
