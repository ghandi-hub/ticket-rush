<script lang="ts">
  import { createQuery } from '@tanstack/svelte-query';
  import { apiGet } from '$lib/api';
  import { auth } from '$lib/stores/auth.svelte';

  interface NotificationList {
    unreadCount: number;
  }

  const query = createQuery<NotificationList, Error>({
    queryKey: ['notifications', 'unread'],
    queryFn: () => apiGet<NotificationList>('/notifications?limit=1&unreadOnly=true'),
    enabled: !!auth.currentUser,
    refetchInterval: 30_000
  });

  const unread = $derived($query.data?.unreadCount ?? 0);
</script>

<a
  href="/notifications"
  class="relative inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-ink/80 hover:bg-base hover:text-ink"
  aria-label={unread > 0 ? `Notifikasi, ${unread} belum dibaca` : 'Notifikasi'}
>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    class="h-5 w-5"
    aria-hidden="true"
  >
    <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
    <path d="M13.7 21a2 2 0 0 1-3.4 0" />
  </svg>
  {#if unread > 0}
    <span
      class="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-bold text-white"
    >
      {unread > 99 ? '99+' : unread}
    </span>
  {/if}
</a>
