<script lang="ts">
  import Badge from './Badge.svelte';
  import { formatDateTime } from '$lib/utils/format';
  import { cn } from '$lib/utils/cn';

  export interface EventSummary {
    id: string;
    slug: string;
    title: string;
    venueName: string;
    eventStartAt: string;
    status: string;
    bannerUrl: string | null;
  }

  interface Props {
    event: EventSummary;
    class?: string;
  }

  let { event, class: className }: Props = $props();

  const initial = $derived(event.title.charAt(0).toUpperCase());
</script>

<a
  href="/events/{event.id}"
  class={cn(
    'group block overflow-hidden rounded-lg border border-border bg-surface transition-shadow hover:shadow-md',
    className
  )}
>
  {#if event.bannerUrl}
    <img
      src={event.bannerUrl}
      alt={event.title}
      class="aspect-video w-full object-cover"
      loading="lazy"
    />
  {:else}
    <div class="flex aspect-video w-full items-center justify-center bg-border/50">
      <span class="font-display text-6xl font-bold text-primary">{initial}</span>
    </div>
  {/if}

  <div class="flex flex-col gap-1.5 p-4">
    <h3 class="font-display line-clamp-2 text-lg font-semibold text-ink group-hover:text-primary">
      {event.title}
    </h3>
    <p class="text-sm text-ink/70">{formatDateTime(event.eventStartAt)}</p>
    <p class="text-sm text-ink/70">{event.venueName}</p>
    <div class="mt-1">
      <Badge variant="outline">{event.status}</Badge>
    </div>
  </div>
</a>
