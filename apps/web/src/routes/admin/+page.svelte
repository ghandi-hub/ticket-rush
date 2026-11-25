<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, ApiError } from '$lib/api';
  import { formatIDR } from '$lib/utils/format';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  interface Overview {
    kpi: {
      activeEvents: number;
      waitingQueue: number;
      activeReservations: number;
      paidOrders: number;
      revenue: number;
      totalUsers: number;
    };
    services: Record<string, string>;
    queues: Array<{ name: string; waiting: number; active: number; delayed: number; failed: number; completed: number }>;
  }

  const query = createQuery<Overview, ApiError>({
    queryKey: ['admin', 'overview'],
    queryFn: () => apiGet<Overview>('/admin/monitoring/overview'),
    refetchInterval: 10_000
  });

  const data = $derived($query.data);

  const kpiCards = $derived(
    data
      ? [
          { label: 'Event Aktif', value: String(data.kpi.activeEvents) },
          { label: 'Antrean WAITING', value: String(data.kpi.waitingQueue) },
          { label: 'Reservasi Aktif', value: String(data.kpi.activeReservations) },
          { label: 'Order PAID', value: String(data.kpi.paidOrders) },
          { label: 'Total Revenue', value: formatIDR(data.kpi.revenue) },
          { label: 'Total Users', value: String(data.kpi.totalUsers) }
        ]
      : []
  );
</script>

<main class="mx-auto w-full max-w-6xl px-4 py-10">
  <header class="mb-6 flex flex-col gap-2">
    <h1 class="font-display text-3xl font-bold text-ink">Admin Dashboard</h1>
    <p class="text-sm text-ink/70">Ringkasan operasional platform. Auto-refresh 10 detik.</p>
  </header>

  {#if $query.isLoading}
    <div class="grid grid-cols-2 gap-4 lg:grid-cols-3">
      {#each Array(6) as _, i (i)}
        <Skeleton class="h-28 w-full" />
      {/each}
    </div>
  {:else if $query.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$query.error?.message ?? 'Gagal memuat overview'}</p>
      <a href="/" class="text-sm text-primary hover:underline">Kembali ke beranda</a>
    </div>
  {:else if data}
    <section aria-label="KPI" class="mb-8 grid grid-cols-2 gap-4 lg:grid-cols-3">
      {#each kpiCards as card (card.label)}
        <Card>
          <CardContent>
            <div class="flex flex-col gap-1 p-3">
              <span class="text-xs uppercase tracking-wide text-ink/60">{card.label}</span>
              <span class="font-display text-3xl font-bold text-ink">{card.value}</span>
            </div>
          </CardContent>
        </Card>
      {/each}
    </section>

    <section aria-label="Status layanan" class="mb-8">
      <h2 class="mb-3 font-display text-xl font-bold">Status Layanan</h2>
      <div class="flex flex-wrap gap-3">
        {#each Object.entries(data.services) as [service, status] (service)}
          <div class="flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2">
            <span class="text-sm font-medium text-ink">{service.toUpperCase()}</span>
            <Badge variant={status === 'UP' ? 'success' : 'destructive'}>{status}</Badge>
          </div>
        {/each}
      </div>
    </section>

    <section aria-label="Aksi cepat" class="mb-8">
      <h2 class="mb-3 font-display text-xl font-bold">Aksi Cepat</h2>
      <nav class="flex flex-wrap gap-3" aria-label="Tautan admin">
        <a href="/admin/events" class="rounded-lg border border-border bg-surface px-4 py-3 text-sm font-medium text-ink hover:border-primary/50">
          Kelola Event
        </a>
        <a href="/admin/tickets" class="rounded-lg border border-border bg-surface px-4 py-3 text-sm font-medium text-ink hover:border-primary/50">
          Order &amp; Tiket
        </a>
        <a href="/admin/monitoring" class="rounded-lg border border-border bg-surface px-4 py-3 text-sm font-medium text-ink hover:border-primary/50">
          Monitoring
        </a>
      </nav>
    </section>

    <section aria-label="Panjang antrean BullMQ">
      <h2 class="mb-3 font-display text-xl font-bold">Antrean BullMQ</h2>
      <div class="overflow-hidden rounded-lg border border-border">
        <table class="w-full text-sm">
          <thead class="bg-surface text-left text-xs uppercase tracking-wide text-ink/60">
            <tr>
              <th class="px-4 py-2">Queue</th>
              <th class="px-4 py-2">Waiting</th>
              <th class="px-4 py-2">Active</th>
              <th class="px-4 py-2">Delayed</th>
              <th class="px-4 py-2">Failed</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            {#each data.queues as queue (queue.name)}
              <tr>
                <td class="px-4 py-2 font-mono text-xs">{queue.name}</td>
                <td class="px-4 py-2">{queue.waiting}</td>
                <td class="px-4 py-2">{queue.active}</td>
                <td class="px-4 py-2">{queue.delayed}</td>
                <td class="px-4 py-2 {queue.failed > 0 ? 'font-semibold text-danger' : ''}">
                  {queue.failed}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}
</main>
