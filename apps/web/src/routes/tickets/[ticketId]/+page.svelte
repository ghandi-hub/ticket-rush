<script lang="ts">
  import { page } from '$app/state';
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, ApiError } from '$lib/api';
  import { formatDateTime } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  const ticketId = $derived(page.params.ticketId as string);

  interface TicketDetail {
    ticket: {
      id: string;
      ticketCode: string;
      status: 'ISSUED' | 'CHECKED_IN' | 'VOIDED';
      attendeeName: string;
      qrPayload: string;
      issuedAt: string;
      checkedInAt: string | null;
    };
    event: { name: string; slug: string; venue: string; startsAt: string };
    category: { name: string; seatingType: string };
    seat: { section: string; rowLabel: string; seatNumber: number } | null;
    order: { orderNumber: string };
  }

  const query = createQuery<TicketDetail, ApiError>({
    queryKey: ['ticket', ticketId],
    queryFn: () => apiGet<TicketDetail>(`/tickets/${ticketId}`),
    retry: false
  });

  const data = $derived($query.data);
  const ticket = $derived(data?.ticket);
  const seatLine = $derived(
    data?.seat
      ? `${data.seat.section} / Baris ${data.seat.rowLabel} / Kursi ${data.seat.seatNumber}`
      : 'General Admission'
  );
</script>

<main class="mx-auto w-full max-w-xl px-4 py-10">
  {#if $query.isLoading}
    <div class="flex flex-col gap-4">
      <Skeleton class="h-9 w-1/2" />
      <Skeleton class="h-64 w-full" />
    </div>
  {:else if $query.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$query.error?.message ?? 'Tiket tidak ditemukan'}</p>
      <a href="/tickets" class="text-sm font-medium text-primary hover:underline">
        Kembali ke daftar tiket
      </a>
    </div>
  {:else if ticket && data}
    <div class="flex flex-col gap-5">
      <a href="/tickets" class="self-start text-sm text-ink/60 hover:text-ink">
        ← Tiket Saya
      </a>

      <div class="overflow-hidden rounded-xl border-2 border-ink bg-surface">
        <div class="border-b-2 border-dashed border-ink/20 bg-primary/5 p-6 text-center">
          <h1 class="font-display text-2xl font-bold text-ink">{data.event.name}</h1>
          <p class="mt-1 text-sm text-ink/70">{data.event.venue}</p>
          <p class="text-sm text-ink/70">{formatDateTime(data.event.startsAt)}</p>
        </div>

        <div class="flex flex-col gap-4 p-6">
          <div class="flex items-center justify-between">
            <span class="text-sm text-ink/70">Status</span>
            <Badge
              variant={ticket.status === 'CHECKED_IN'
                ? 'success'
                : ticket.status === 'VOIDED'
                  ? 'destructive'
                  : 'default'}
            >
              {ticket.status}
            </Badge>
          </div>

          <dl class="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <div>
              <dt class="text-xs uppercase tracking-wide text-ink/60">Kategori</dt>
              <dd class="font-medium">{data.category.name}</dd>
            </div>
            <div>
              <dt class="text-xs uppercase tracking-wide text-ink/60">Kursi</dt>
              <dd class="font-medium">{seatLine}</dd>
            </div>
            <div>
              <dt class="text-xs uppercase tracking-wide text-ink/60">Pemegang</dt>
              <dd class="font-medium">{ticket.attendeeName}</dd>
            </div>
            <div>
              <dt class="text-xs uppercase tracking-wide text-ink/60">Order</dt>
              <dd class="font-mono text-xs">{data.order.orderNumber}</dd>
            </div>
          </dl>

          <div class="rounded-lg border border-border bg-base p-4 text-center">
            <p class="text-xs uppercase tracking-wide text-ink/60">Kode Tiket</p>
            <p class="mt-1 font-mono text-lg font-bold tracking-wider text-ink">
              {ticket.ticketCode}
            </p>
          </div>

          <div class="rounded-lg border border-border bg-base p-3">
            <p class="text-xs uppercase tracking-wide text-ink/60">QR Payload</p>
            <p class="mt-1 break-all font-mono text-[10px] leading-relaxed text-ink/70">
              {ticket.qrPayload}
            </p>
          </div>

          <p class="text-center text-xs text-ink/50">
            Diterbitkan {formatDateTime(ticket.issuedAt)}
            {#if ticket.checkedInAt}
              · Check-in {formatDateTime(ticket.checkedInAt)}
            {/if}
          </p>
        </div>
      </div>

      <div class="flex gap-2">
        <Button variant="outline" onclick={() => window.print()} class="flex-1">
          Cetak / Simpan PDF
        </Button>
      </div>
    </div>
  {/if}
</main>
