<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, apiGetBlob, ApiError } from '$lib/api';
  import { formatIDR, formatDateTime } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  interface Ticket {
    id: string;
    ticketCode: string;
    status: 'ISSUED' | 'CHECKED_IN' | 'VOIDED';
    attendeeName: string;
    qrPayload: string;
    issuedAt: string;
    checkedInAt: string | null;
    eventTitle: string;
    categoryName: string;
    orderNumber: string;
    totalAmount: number;
    currency: string;
  }

  interface TicketsResponse {
    tickets: Ticket[];
    page: number;
    limit: number;
    total: number;
  }

  let page = $state(1);
  let downloading = $state<string | null>(null);
  let errorMsg = $state('');

  const LIMIT = 10;

  const query = createQuery<TicketsResponse, ApiError>({
    queryKey: ['tickets', page],
    queryFn: () => apiGet<TicketsResponse>(`/tickets?page=${page}&limit=${LIMIT}`)
  });

  const data = $derived($query.data);
  const tickets = $derived(data?.tickets ?? []);
  const totalPages = $derived(data ? Math.max(1, Math.ceil(data.total / LIMIT)) : 1);

  async function download(ticket: Ticket, format: 'json' | 'html') {
    downloading = ticket.id;
    errorMsg = '';
    try {
      const blob = await apiGetBlob(`/tickets/${ticket.id}/download?format=${format}`);
      const ext = format === 'json' ? 'json' : 'html';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ticket-${ticket.ticketCode}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal mengunduh tiket';
    } finally {
      downloading = null;
    }
  }
</script>

<main class="mx-auto w-full max-w-4xl px-4 py-10">
  <header class="mb-6 flex flex-col gap-2">
    <h1 class="font-display text-3xl font-bold text-ink">Tiket Saya</h1>
    <p class="text-sm text-ink/70">Semua E-Ticket yang sudah diterbitkan untuk akunmu.</p>
  </header>

  {#if $query.isLoading}
    <div class="flex flex-col gap-4">
      {#each Array(3) as _, i (i)}
        <Skeleton class="h-32 w-full" />
      {/each}
    </div>
  {:else if $query.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$query.error?.message ?? 'Gagal memuat tiket'}</p>
      <Button variant="outline" size="sm" onclick={() => $query.refetch()}>Coba Lagi</Button>
    </div>
  {:else if tickets.length === 0}
    <Card>
      <CardContent>
        <div class="flex flex-col items-center gap-3 py-10 text-center">
          <p class="font-display text-lg font-bold text-ink">Belum ada tiket</p>
          <p class="text-sm text-ink/70">Selesaikan pembelian untuk melihat E-Ticket di sini.</p>
          <a href="/events" class="text-sm font-medium text-primary hover:underline">
            Jelajahi event
          </a>
        </div>
      </CardContent>
    </Card>
  {:else}
    <div class="flex flex-col gap-4">
      {#each tickets as ticket (ticket.id)}
        <Card>
          <CardContent>
            <div class="flex flex-col gap-4 p-2 sm:flex-row sm:items-start sm:justify-between">
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center gap-2">
                  <h2 class="font-display text-lg font-bold text-ink">{ticket.eventTitle}</h2>
                  <Badge variant={ticket.status === 'CHECKED_IN' ? 'success' : ticket.status === 'VOIDED' ? 'destructive' : 'default'}>
                    {ticket.status}
                  </Badge>
                </div>
                <p class="mt-1 text-sm text-ink/70">
                  {ticket.categoryName} · {ticket.attendeeName}
                </p>
                <p class="text-sm text-ink/50">
                  {ticket.orderNumber} · Diterbitkan {formatDateTime(ticket.issuedAt)}
                </p>
                <p class="mt-2 font-mono text-sm text-ink">
                  {ticket.ticketCode}
                </p>
                {#if ticket.checkedInAt}
                  <p class="text-xs text-success">
                    Check-in: {formatDateTime(ticket.checkedInAt)}
                  </p>
                {/if}
              </div>

              <div class="flex shrink-0 gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onclick={() => download(ticket, 'html')}
                  loading={downloading === ticket.id}
                >
                  Unduh E-Ticket
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      {/each}
    </div>

    {#if totalPages > 1}
      <nav class="mt-6 flex items-center justify-center gap-2" aria-label="Halaman tiket">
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

  {#if errorMsg}
    <p class="mt-4 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger" role="alert">
      {errorMsg}
    </p>
  {/if}
</main>
