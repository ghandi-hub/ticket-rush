<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { onMount } from 'svelte';
  import { apiGet, apiPost, ApiError } from '$lib/api';
  import { newIdempotencyKey } from '$lib/idempotency';
  import { formatIDR } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  const orderId = $derived(page.params.orderId as string);
  const queryClient = useQueryClient();

  interface Order {
    id: string;
    orderNumber: string;
    eventId: string;
    status: 'PENDING_PAYMENT' | 'PAID' | 'CANCELLED' | 'REFUNDED' | 'EXPIRED';
    totalAmount: number;
    currency: string;
    createdAt: string;
  }

  interface OrderDetail {
    order: Order;
    payments: Array<{ id: string; status: string; amount: number }>;
    tickets: unknown[];
  }

  let errorMsg = $state('');
  let pending = $state<'SUCCEEDED' | 'DELAYED_SUCCESS' | 'FAILED' | null>(null);
  let issued = $state(false);

  const query = createQuery<OrderDetail, ApiError>({
    queryKey: ['order', orderId],
    queryFn: () => apiGet<OrderDetail>(`/orders/${orderId}`),
    retry: false,
    // After a successful simulation we poll until e-tickets are issued.
    refetchInterval: (q) => (q.state.data?.order.status === 'PAID' ? 2000 : false)
  });

  const data = $derived($query.data);
  const order = $derived(data?.order);
  const isPaid = $derived(order?.status === 'PAID');

  // Issuance is asynchronous (worker consumes order.paid). When the order is
  // PAID and the poll returns tickets, navigate to the e-ticket list.
  $effect(() => {
    if (isPaid && data && data.tickets.length > 0 && !issued) {
      issued = true;
      goto(`/tickets?orderId=${orderId}`);
    }
  });

  onMount(() => () => {});

  async function simulate(mode: 'SUCCEEDED' | 'DELAYED_SUCCESS' | 'FAILED') {
    pending = mode;
    errorMsg = '';
    try {
      await apiPost(
        '/payments/simulate',
        { orderId, simulationMode: mode },
        newIdempotencyKey()
      );
      await queryClient.refetchQueries({ queryKey: ['order', orderId] });
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Simulasi pembayaran gagal';
    } finally {
      pending = null;
    }
  }

  async function cancelOrder() {
    pending = 'FAILED';
    errorMsg = '';
    try {
      await apiPost(`/orders/${orderId}/cancel`, undefined, newIdempotencyKey());
      await queryClient.refetchQueries({ queryKey: ['order', orderId] });
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal membatalkan order';
    } finally {
      pending = null;
    }
  }
</script>

<main class="mx-auto w-full max-w-2xl px-4 py-10">
  {#if $query.isLoading}
    <div class="flex flex-col gap-4">
      <Skeleton class="h-9 w-2/3" />
      <Skeleton class="h-40 w-full" />
    </div>
  {:else if $query.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$query.error?.message ?? 'Order tidak ditemukan'}</p>
      <a href="/dashboard" class="text-sm font-medium text-primary hover:underline">
        Kembali ke dashboard
      </a>
    </div>
  {:else if order}
    <div class="flex flex-col gap-6">
      <div
        class="flex items-center gap-3 rounded-lg border border-accent/40 bg-accent/10 p-3 text-sm text-ink"
        role="status"
      >
        <span class="font-semibold text-accent">MODE SIMULASI</span>
        <span class="text-ink/70">Tidak ada transaksi uang nyata. Ini hanya pengujian alur.</span>
      </div>

      <header class="flex flex-col gap-2">
        <h1 class="font-display text-3xl font-bold text-ink">Simulasi Pembayaran</h1>
        <p class="text-sm text-ink/70">
          Order <span class="font-mono">{order.orderNumber}</span>
        </p>
      </header>

      <Card>
        <CardContent>
          <div class="flex flex-col gap-4 p-2">
            <div class="flex items-center justify-between">
              <span class="text-sm text-ink/70">Status order</span>
              <Badge variant={isPaid ? 'success' : order.status === 'CANCELLED' ? 'destructive' : 'outline'}>
                {order.status}
              </Badge>
            </div>
            <div class="flex items-center justify-between border-t border-border pt-3">
              <span class="font-medium">Total tagihan</span>
              <span class="font-display text-2xl font-bold text-primary">
                {formatIDR(order.totalAmount)}
              </span>
            </div>
          </div>
        </CardContent>
      </Card>

      {#if isPaid}
        <div class="flex flex-col items-start gap-2 rounded-lg border border-success/40 bg-success/10 p-5">
          <p class="font-display text-lg font-bold text-success">Pembayaran Berhasil</p>
          <p class="text-sm text-ink/80" aria-live="polite">
            Menerbitkan E-Ticket... {data && data.tickets.length > 0 ? 'Selesai, mengalihkan' : 'sebentar lagi'}
          </p>
          {#if data && data.tickets.length === 0}
            <a href={`/tickets?orderId=${orderId}`} class="text-sm font-medium text-primary hover:underline">
              Buka tiket saya
            </a>
          {/if}
        </div>
      {:else if order.status === 'CANCELLED'}
        <div class="rounded-lg border border-border bg-surface p-5">
          <p class="font-display text-lg font-bold text-ink">Order dibatalkan</p>
          <a href={`/events/${order.eventId}`} class="text-sm text-primary hover:underline">
            Kembali ke event
          </a>
        </div>
      {:else}
        <div class="flex flex-col gap-3">
          <Button size="lg" onclick={() => simulate('SUCCEEDED')} loading={pending === 'SUCCEEDED'}>
            Simulasi Pembayaran Berhasil
          </Button>
          <Button
            variant="outline"
            size="lg"
            onclick={() => simulate('DELAYED_SUCCESS')}
            loading={pending === 'DELAYED_SUCCESS'}
          >
            Simulasi Berhasil Tertunda (3 detik)
          </Button>
          <Button variant="danger" onclick={() => simulate('FAILED')} loading={pending === 'FAILED'}>
            Simulasi Pembayaran Gagal
          </Button>
        </div>

        <button
          type="button"
          class="self-start text-sm text-ink/60 underline hover:text-ink"
          onclick={cancelOrder}
          disabled={pending !== null}
        >
          Batalkan order ini
        </button>
      {/if}

      {#if errorMsg}
        <p class="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger" role="alert">
          {errorMsg}
        </p>
      {/if}
    </div>
  {/if}
</main>
