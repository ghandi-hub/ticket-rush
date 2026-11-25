<script lang="ts">
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { apiGet, apiPatch, ApiError } from '$lib/api';
  import { newIdempotencyKey } from '$lib/idempotency';
  import { formatDateTime } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';
  import { cn } from '$lib/utils/cn';

  interface Notification {
    id: string;
    eventType: string;
    title: string;
    body: string;
    actionUrl: string | null;
    readAt: string | null;
    createdAt: string;
  }

  interface NotificationsResponse {
    notifications: Notification[];
    page: number;
    limit: number;
    total: number;
    unreadCount: number;
  }

  let page = $state(1);
  let markingAll = $state(false);
  let errorMsg = $state('');
  const LIMIT = 20;

  const queryClient = useQueryClient();

  const query = createQuery<NotificationsResponse, ApiError>({
    queryKey: ['notifications', 'list', page],
    queryFn: () => apiGet<NotificationsResponse>(`/notifications?page=${page}&limit=${LIMIT}`),
    refetchInterval: 60_000
  });

  const data = $derived($query.data);
  const notifications = $derived(data?.notifications ?? []);
  const totalPages = $derived(data ? Math.max(1, Math.ceil(data.total / LIMIT)) : 1);
  const unreadCount = $derived(data?.unreadCount ?? 0);

  async function markRead(notification: Notification) {
    if (notification.readAt) return;
    errorMsg = '';
    try {
      await apiPatch(`/notifications/${notification.id}/read`, {}, newIdempotencyKey());
      await queryClient.refetchQueries({ queryKey: ['notifications'] });
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal menandai notifikasi';
    }
  }

  async function markAllRead() {
    markingAll = true;
    errorMsg = '';
    try {
      await apiPatch('/notifications/read-all', {}, newIdempotencyKey());
      await queryClient.refetchQueries({ queryKey: ['notifications'] });
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal menandai semua notifikasi';
    } finally {
      markingAll = false;
    }
  }
</script>

<main class="mx-auto w-full max-w-2xl px-4 py-10">
  <header class="mb-6 flex items-start justify-between gap-4">
    <div class="flex flex-col gap-2">
      <h1 class="font-display text-3xl font-bold text-ink">Notifikasi</h1>
      <p class="text-sm text-ink/70">
        {unreadCount > 0 ? `${unreadCount} belum dibaca` : 'Semua sudah dibaca'}
      </p>
    </div>
    {#if unreadCount > 0}
      <Button variant="outline" size="sm" onclick={markAllRead} loading={markingAll}>
        Tandai semua dibaca
      </Button>
    {/if}
  </header>

  {#if $query.isLoading}
    <div class="flex flex-col gap-3">
      {#each Array(4) as _, i (i)}
        <Skeleton class="h-20 w-full" />
      {/each}
    </div>
  {:else if $query.isError}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">{$query.error?.message ?? 'Gagal memuat notifikasi'}</p>
      <Button variant="outline" size="sm" onclick={() => $query.refetch()}>Coba Lagi</Button>
    </div>
  {:else if notifications.length === 0}
    <Card>
      <CardContent>
        <div class="flex flex-col items-center gap-3 py-10 text-center">
          <p class="font-display text-lg font-bold text-ink">Belum ada notifikasi</p>
          <p class="text-sm text-ink/70">Notifikasi antrean, pembayaran, dan tiket akan muncul di sini.</p>
        </div>
      </CardContent>
    </Card>
  {:else}
    <ul class="flex flex-col gap-2">
      {#each notifications as notification (notification.id)}
        <li>
          <Card>
            <CardContent>
              <div
                class={cn(
                  'flex flex-col gap-1.5 p-2',
                  !notification.readAt && 'border-l-2 border-primary pl-4'
                )}
              >
                <div class="flex items-start justify-between gap-3">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="font-semibold text-ink">{notification.title}</span>
                    {#if !notification.readAt}
                      <Badge>Baru</Badge>
                    {/if}
                  </div>
                  <span class="shrink-0 text-xs text-ink/50">
                    {formatDateTime(notification.createdAt)}
                  </span>
                </div>
                <p class="text-sm text-ink/80">{notification.body}</p>
                <div class="flex items-center gap-3">
                  {#if notification.actionUrl}
                    <a
                      href={notification.actionUrl}
                      class="text-sm font-medium text-primary hover:underline"
                      onclick={() => markRead(notification)}
                    >
                      Buka
                    </a>
                  {/if}
                  {#if !notification.readAt}
                    <button
                      type="button"
                      class="text-xs text-ink/60 underline hover:text-ink"
                      onclick={() => markRead(notification)}
                    >
                      Tandai dibaca
                    </button>
                  {/if}
                </div>
              </div>
            </CardContent>
          </Card>
        </li>
      {/each}
    </ul>

    {#if totalPages > 1}
      <nav class="mt-6 flex items-center justify-center gap-2" aria-label="Halaman notifikasi">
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
