<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet, ApiError } from '$lib/api';
  import { formatDateTime } from '$lib/utils/format';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  interface Overview {
    kpi: Record<string, number>;
    services: Record<string, string>;
    queues: Array<{
      name: string;
      waiting: number;
      active: number;
      delayed: number;
      failed: number;
      completed: number;
    }>;
  }

  interface AuditLog {
    id: string;
    action: string;
    entityType: string;
    entityId: string;
    actorEmail: string | null;
    createdAt: string;
  }

  interface AuditResponse {
    auditLogs: AuditLog[];
    total: number;
    page: number;
    totalPages: number;
  }

  const overviewQuery = createQuery<Overview, ApiError>({
    queryKey: ['admin', 'overview'],
    queryFn: () => apiGet<Overview>('/admin/monitoring/overview'),
    refetchInterval: 10_000
  });

  const auditQuery = createQuery<AuditResponse, ApiError>({
    queryKey: ['admin', 'audit'],
    queryFn: () => apiGet<AuditResponse>('/admin/audit-logs?limit=15')
  });

  const overview = $derived($overviewQuery.data);
  const logs = $derived($auditQuery.data?.auditLogs ?? []);
</script>

<main class="mx-auto w-full max-w-6xl px-4 py-10">
  <header class="mb-6 flex flex-wrap items-end justify-between gap-3">
    <div class="flex flex-col gap-2">
      <h1 class="font-display text-3xl font-bold text-ink">Monitoring</h1>
      <p class="text-sm text-ink/70">Kesehatan infrastruktur dan antrean BullMQ. Auto-refresh 10 detik.</p>
    </div>
    <a
      href="http://localhost:3000/grafana"
      target="_blank"
      rel="noopener noreferrer"
      class="rounded-md border border-border bg-surface px-4 py-2 text-sm font-medium text-ink hover:border-primary/50"
    >
      Buka Grafana Dashboard
    </a>
  </header>

  {#if $overviewQuery.isLoading}
    <div class="flex flex-col gap-4">
      <Skeleton class="h-24 w-full" />
      <Skeleton class="h-64 w-full" />
    </div>
  {:else if $overviewQuery.isError}
    <div class="rounded-lg border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
      {$overviewQuery.error?.message ?? 'Gagal memuat monitoring'}
    </div>
  {:else if overview}
    <section aria-label="Kesehatan layanan" class="mb-8">
      <h2 class="mb-3 font-display text-xl font-bold">Kesehatan Layanan</h2>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {#each Object.entries(overview.services) as [service, status] (service)}
          <Card>
            <CardContent>
              <div class="flex flex-col gap-2 p-3">
                <span class="text-xs uppercase tracking-wide text-ink/60">{service}</span>
                <Badge variant={status === 'UP' ? 'success' : 'destructive'}>{status}</Badge>
              </div>
            </CardContent>
          </Card>
        {/each}
      </div>
    </section>

    <section aria-label="BullMQ" class="mb-8">
      <h2 class="mb-3 font-display text-xl font-bold">Antrean BullMQ</h2>
      <div class="overflow-x-auto rounded-lg border border-border">
        <table class="w-full text-sm">
          <thead class="bg-surface text-left text-xs uppercase tracking-wide text-ink/60">
            <tr>
              <th class="px-4 py-2">Queue</th>
              <th class="px-4 py-2">Waiting</th>
              <th class="px-4 py-2">Active</th>
              <th class="px-4 py-2">Delayed</th>
              <th class="px-4 py-2">Failed</th>
              <th class="px-4 py-2">Completed</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            {#each overview.queues as queue (queue.name)}
              <tr>
                <td class="px-4 py-2 font-mono text-xs">{queue.name}</td>
                <td class="px-4 py-2">{queue.waiting}</td>
                <td class="px-4 py-2">{queue.active}</td>
                <td class="px-4 py-2">{queue.delayed}</td>
                <td class="px-4 py-2 {queue.failed > 0 ? 'font-semibold text-danger' : ''}">{queue.failed}</td>
                <td class="px-4 py-2">{queue.completed}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>
  {/if}

  <section aria-label="Audit log">
    <h2 class="mb-3 font-display text-xl font-bold">Audit Log Terbaru</h2>
    {#if $auditQuery.isLoading}
      <Skeleton class="h-40 w-full" />
    {:else if $auditQuery.isError}
      <p class="text-sm text-danger">{$auditQuery.error?.message ?? 'Gagal memuat audit log'}</p>
    {:else if logs.length === 0}
      <p class="text-sm text-ink/60">Belum ada aktivitas admin tercatat.</p>
    {:else}
      <div class="overflow-x-auto rounded-lg border border-border">
        <table class="w-full text-sm">
          <thead class="bg-surface text-left text-xs uppercase tracking-wide text-ink/60">
            <tr>
              <th class="px-4 py-2">Waktu</th>
              <th class="px-4 py-2">Aktor</th>
              <th class="px-4 py-2">Aksi</th>
              <th class="px-4 py-2">Entitas</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            {#each logs as log (log.id)}
              <tr>
                <td class="whitespace-nowrap px-4 py-2 text-xs text-ink/60">
                  {formatDateTime(log.createdAt)}
                </td>
                <td class="px-4 py-2 text-xs">{log.actorEmail ?? '—'}</td>
                <td class="px-4 py-2 font-mono text-xs">{log.action}</td>
                <td class="px-4 py-2 text-xs text-ink/70">
                  {log.entityType}
                  <span class="text-ink/40">/ {log.entityId.slice(0, 8)}</span>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  </section>
</main>
