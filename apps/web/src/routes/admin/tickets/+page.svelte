<script lang="ts">
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { apiGet, apiPost, ApiError } from '$lib/api';
  import { newIdempotencyKey } from '$lib/idempotency';
  import { formatIDR, formatDateTime } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Input from '$lib/components/Input.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import { cn } from '$lib/utils/cn';

  interface Order {
    id: string;
    orderNumber: string;
    eventId: string;
    userId: string;
    status: string;
    totalAmount: number;
    totalQuantity: number;
    createdAt: string;
  }

  interface OrdersResponse {
    orders: Order[];
    page: number;
    limit: number;
    total: number;
  }

  interface OrderDetail {
    order: Order;
    payments: Array<{ id: string; status: string; amount: number }>;
  }

  const STATUSES = [
    '',
    'PENDING_PAYMENT',
    'PAID',
    'TICKETS_ISSUED',
    'FAILED',
    'CANCELLED',
    'REFUNDED'
  ] as const;

  const STATUS_VARIANT: Record<string, 'success' | 'default' | 'destructive' | 'outline' | 'secondary'> = {
    PENDING_PAYMENT: 'secondary',
    PAID: 'success',
    TICKETS_ISSUED: 'success',
    FAILED: 'destructive',
    CANCELLED: 'destructive',
    REFUNDED: 'outline'
  };

  const queryClient = useQueryClient();

  let tab = $state<'orders' | 'checkin'>('orders');
  let page = $state(1);
  let statusFilter = $state<string>('');
  const LIMIT = 10;

  let infoMsg = $state('');
  let errorMsg = $state('');

  const ordersQueryStore = createQuery<OrdersResponse, ApiError>({
    queryKey: ['admin', 'orders', page, statusFilter],
    queryFn: () => {
      const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
      if (statusFilter) params.set('status', statusFilter);
      return apiGet<OrdersResponse>(`/admin/orders?${params.toString()}`);
    }
  });

  const ordersResult = $derived($ordersQueryStore);
  const orders = $derived(ordersResult.data?.orders ?? []);
  const totalPages = $derived(
    ordersResult.data ? Math.max(1, Math.ceil(ordersResult.data.total / LIMIT)) : 1
  );

  // --- Refund modal state ---
  let refundOrder = $state<Order | null>(null);
  let refundPaymentId = $state('');
  let refundReason = $state('');
  let refundLoading = $state(false);
  let refundLoadingPayments = $state(false);

  async function openRefund(order: Order) {
    refundOrder = order;
    refundReason = '';
    refundPaymentId = '';
    errorMsg = '';
    infoMsg = '';
    refundLoadingPayments = true;
    try {
      const detail = await apiGet<OrderDetail>(`/orders/${order.id}`);
      const succeeded = detail.payments.find((p) => p.status === 'SUCCEEDED');
      refundPaymentId = succeeded?.id ?? '';
      if (!succeeded) {
        errorMsg = 'Order ini tidak punya pembayaran SUCCEEDED untuk direfund.';
      }
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal memuat pembayaran order';
    } finally {
      refundLoadingPayments = false;
    }
  }

  async function submitRefund() {
    if (!refundPaymentId) return;
    refundLoading = true;
    errorMsg = '';
    try {
      await apiPost(
        `/payments/${refundPaymentId}/refund-simulate`,
        { reason: refundReason },
        newIdempotencyKey()
      );
      infoMsg = `Order ${refundOrder?.orderNumber ?? ''} direfund. Tiket di-void, kuota dilepas.`;
      refundOrder = null;
      await queryClient.refetchQueries({ queryKey: ['admin', 'orders'] });
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal memproses refund';
    } finally {
      refundLoading = false;
    }
  }

  // --- Check-in panel state ---
  let ticketIdInput = $state('');
  let qrPayloadInput = $state('');
  let checkInLoading = $state(false);
  let checkInResult = $state<{ ticketId: string; status: string; checkedInAt: string } | null>(null);

  async function checkIn() {
    checkInLoading = true;
    errorMsg = '';
    infoMsg = '';
    checkInResult = null;
    try {
      const body: Record<string, string> = {};
      if (qrPayloadInput.trim()) body.qrPayload = qrPayloadInput.trim();
      const result = await apiPost<{ ticketId: string; status: string; checkedInAt: string }>(
        `/admin/tickets/${ticketIdInput.trim()}/check-in`,
        body,
        newIdempotencyKey()
      );
      checkInResult = result;
      infoMsg = `Tiket ${result.ticketId.slice(0, 8)} berhasil check-in.`;
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal check-in tiket';
    } finally {
      checkInLoading = false;
    }
  }
</script>

<main class="mx-auto w-full max-w-6xl px-4 py-10">
  <header class="mb-6 flex flex-col gap-2">
    <h1 class="font-display text-3xl font-bold text-ink">Order &amp; Tiket</h1>
    <p class="text-sm text-ink/70">Pantau order global, jalankan refund simulasi, dan check-in tiket.</p>
  </header>

  <div class="mb-6 flex gap-2 border-b border-border" role="tablist">
    <button
      type="button"
      role="tab"
      aria-selected={tab === 'orders'}
      class={cn(
        '-mb-px border-b-2 px-4 py-2 text-sm font-medium',
        tab === 'orders' ? 'border-primary text-ink' : 'border-transparent text-ink/60 hover:text-ink'
      )}
      onclick={() => (tab = 'orders')}
    >
      Order
    </button>
    <button
      type="button"
      role="tab"
      aria-selected={tab === 'checkin'}
      class={cn(
        '-mb-px border-b-2 px-4 py-2 text-sm font-medium',
        tab === 'checkin' ? 'border-primary text-ink' : 'border-transparent text-ink/60 hover:text-ink'
      )}
      onclick={() => (tab = 'checkin')}
    >
      Check-in Tiket
    </button>
  </div>

  {#if infoMsg}
    <p class="mb-4 rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-success" role="status">
      {infoMsg}
    </p>
  {/if}
  {#if errorMsg}
    <p class="mb-4 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger" role="alert">
      {errorMsg}
    </p>
  {/if}

  {#if tab === 'orders'}
    <div class="mb-4 flex flex-wrap items-end gap-3">
      <label class="flex flex-col gap-1 text-sm">
        <span class="text-xs uppercase tracking-wide text-ink/60">Filter status</span>
        <select
          bind:value={statusFilter}
          onchange={() => (page = 1)}
          class="h-10 rounded-md border border-border bg-surface px-3 text-sm"
        >
          {#each STATUSES as s (s)}
            <option value={s}>{s === '' ? 'Semua status' : s}</option>
          {/each}
        </select>
      </label>
      <Button variant="outline" size="sm" onclick={() => queryClient.refetchQueries({ queryKey: ['admin', 'orders'] })}>Muat ulang</Button>
    </div>

    {#if $ordersQueryStore.isLoading}
      <Skeleton class="h-64 w-full" />
    {:else if $ordersQueryStore.isError}
      <p class="text-sm text-danger">{$ordersQueryStore.error?.message ?? 'Gagal memuat order'}</p>
    {:else if orders.length === 0}
      <p class="text-sm text-ink/60">Tidak ada order untuk filter ini.</p>
    {:else}
      <div class="overflow-x-auto rounded-lg border border-border">
        <table class="w-full text-sm">
          <thead class="bg-surface text-left text-xs uppercase tracking-wide text-ink/60">
            <tr>
              <th class="px-4 py-2">Order</th>
              <th class="px-4 py-2">Status</th>
              <th class="px-4 py-2">Qty</th>
              <th class="px-4 py-2">Total</th>
              <th class="px-4 py-2">Dibuat</th>
              <th class="px-4 py-2 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            {#each orders as order (order.id)}
              <tr>
                <td class="px-4 py-2 font-mono text-xs">{order.orderNumber}</td>
                <td class="px-4 py-2">
                  <Badge variant={STATUS_VARIANT[order.status] ?? 'outline'}>{order.status}</Badge>
                </td>
                <td class="px-4 py-2">{order.totalQuantity}</td>
                <td class="px-4 py-2">{formatIDR(order.totalAmount)}</td>
                <td class="whitespace-nowrap px-4 py-2 text-xs text-ink/60">
                  {formatDateTime(order.createdAt)}
                </td>
                <td class="px-4 py-2 text-right">
                  {#if order.status === 'PAID' || order.status === 'TICKETS_ISSUED'}
                    <button
                      type="button"
                      class="text-sm text-danger hover:underline"
                      onclick={() => openRefund(order)}
                    >
                      Simulate Refund
                    </button>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>

      {#if totalPages > 1}
        <nav class="mt-4 flex items-center justify-center gap-2" aria-label="Halaman order">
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
  {:else}
    <div class="max-w-xl">
      <Card>
        <CardContent>
          <form
            class="flex flex-col gap-4 p-4"
            onsubmit={(e) => {
              e.preventDefault();
              void checkIn();
            }}
          >
            <Input label="Ticket ID" bind:value={ticketIdInput} required placeholder="uuid tiket" />
            <div class="flex flex-col gap-1.5">
              <label for="qr" class="text-sm font-medium">QR Payload (opsional)</label>
              <textarea
                id="qr"
                bind:value={qrPayloadInput}
                rows="3"
                class="rounded-lg border border-border bg-surface p-3 font-mono text-xs"
                placeholder="v1:ticketId:ticketCode:eventId:hmac"
              ></textarea>
              <p class="text-xs text-ink/50">
                Diisi untuk memverifikasi keaslian QR. Kosongkan bila check-in hanya berdasarkan ID.
              </p>
            </div>
            <Button type="submit" loading={checkInLoading}>Check-in Tiket</Button>
          </form>
        </CardContent>
      </Card>

      {#if checkInResult}
        <div class="mt-4 rounded-lg border border-success/40 bg-success/10 p-4 text-sm">
          <p class="font-semibold text-success">Check-in berhasil</p>
          <p class="mt-1 font-mono text-xs text-ink/70">{checkInResult.ticketId}</p>
          <p class="text-xs text-ink/60">
            Status {checkInResult.status} · {formatDateTime(checkInResult.checkedInAt)}
          </p>
        </div>
      {/if}
    </div>
  {/if}
</main>

{#if refundOrder}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4"
    role="presentation"
    onclick={(e) => e.target === e.currentTarget && (refundOrder = null)}
    onkeydown={(e) => e.key === 'Escape' && (refundOrder = null)}
  >
    <div
      class="w-full max-w-md rounded-lg border border-border bg-surface p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="refund-title"
      tabindex="-1"
    >
      <h2 id="refund-title" class="font-display text-xl font-bold">Simulate Refund</h2>
      <p class="mt-1 text-sm text-ink/70">
        Order <span class="font-mono">{refundOrder.orderNumber}</span> · {formatIDR(refundOrder.totalAmount)}
      </p>

      <div class="mt-4 flex flex-col gap-3">
        <label class="flex flex-col gap-1.5 text-sm">
          <span class="font-medium">Alasan refund</span>
          <textarea
            bind:value={refundReason}
            rows="3"
            minlength="5"
            maxlength="200"
            required
            class="rounded-lg border border-border bg-surface p-3 text-sm"
            placeholder="Contoh: event dibatalkan penyelenggara"
          ></textarea>
        </label>

        {#if refundLoadingPayments}
          <p class="text-xs text-ink/60">Memuat data pembayaran...</p>
        {:else if refundPaymentId}
          <p class="rounded-md bg-base p-2 font-mono text-[11px] text-ink/60">
            paymentId: {refundPaymentId}
          </p>
        {/if}

        <p class="text-xs text-ink/50">
          Refund akan mengubah payment → REFUNDED, order → REFUNDED, semua tiket → VOIDED, dan melepas kuota.
        </p>

        <div class="flex justify-end gap-2">
          <Button variant="outline" onclick={() => (refundOrder = null)}>Batal</Button>
          <Button
            variant="danger"
            onclick={submitRefund}
            loading={refundLoading}
            disabled={!refundPaymentId || refundReason.trim().length < 5}
          >
            Proses Refund
          </Button>
        </div>
      </div>
    </div>
  </div>
{/if}
