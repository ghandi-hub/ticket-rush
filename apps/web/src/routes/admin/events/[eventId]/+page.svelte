<script lang="ts">
  import { page } from '$app/state';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { apiGet, apiPatch, apiPost, ApiError } from '$lib/api';
  import { newIdempotencyKey } from '$lib/idempotency';
  import { formatIDR, formatDateTime } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Input from '$lib/components/Input.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  const eventId = $derived(page.params.eventId as string);
  const queryClient = useQueryClient();

  interface EventRow {
    id: string;
    title: string;
    slug: string;
    status: string;
    venueName: string;
    venueAddress: string | null;
    eventStartAt: string;
    eventEndAt: string;
    queueOpenAt: string;
    saleStartAt: string;
    saleEndAt: string;
    waitingRoomEnabled: boolean;
    admissionRatePerMinute: number;
    maxActiveAdmissions: number;
    admissionWindowSeconds: number;
    maxTicketsPerUser: number;
  }

  interface Category {
    id: string;
    name: string;
    seatingType: 'SEATED' | 'GENERAL_ADMISSION';
    priceAmount: number;
    totalQuantity: number;
    availableQuantity: number;
    maxPerUser: number | null;
  }

  interface QueueStats {
    waiting: number;
    admittedActive: number;
    completed: number;
    expired: number;
    admissionRatePerMinute: number;
    maxActiveAdmissions: number;
  }

  interface AdminEventDetail {
    event: EventRow;
    categories: Category[];
  }

  const TRANSITIONS: Record<string, string[]> = {
    DRAFT: ['PUBLISHED', 'CANCELLED'],
    PUBLISHED: ['QUEUE_OPEN', 'ON_SALE', 'CANCELLED'],
    QUEUE_OPEN: ['ON_SALE', 'CANCELLED'],
    ON_SALE: ['SOLD_OUT', 'CLOSED', 'CANCELLED'],
    SOLD_OUT: ['ON_SALE', 'CLOSED', 'CANCELLED'],
    CLOSED: [],
    CANCELLED: []
  };

  const query = createQuery<AdminEventDetail, ApiError>({
    queryKey: ['admin', 'event', eventId],
    queryFn: () => apiGet<AdminEventDetail>(`/admin/events/${eventId}`)
  });

  const statsQuery = createQuery<QueueStats, ApiError>({
    queryKey: ['admin', 'queue-stats', eventId],
    queryFn: () => apiGet<QueueStats>(`/admin/events/${eventId}/queue/stats`),
    refetchInterval: 10_000
  });

  const data = $derived($query.data);
  const event = $derived(data?.event);
  const categories = $derived(data?.categories ?? []);
  const stats = $derived($statsQuery.data);
  const validTargets = $derived(event ? TRANSITIONS[event.status] ?? [] : []);

  let errorMsg = $state('');
  let successMsg = $state('');
  let transitioning = $state(false);
  let configSaving = $state(false);

  let admissionRate = $state(0);
  let maxActive = $state(0);
  let waitingRoom = $state(false);

  $effect(() => {
    if (event) {
      admissionRate = event.admissionRatePerMinute;
      maxActive = event.maxActiveAdmissions;
      waitingRoom = event.waitingRoomEnabled;
    }
  });

  // Category create form
  let catName = $state('');
  let catPrice = $state(0);
  let catQty = $state(0);
  let catSeating = $state<'SEATED' | 'GENERAL_ADMISSION'>('GENERAL_ADMISSION');
  let catSaving = $state(false);

  // Bulk seat form
  let seatSection = $state('A');
  let seatRows = $state('A,B,C');
  let seatPerRow = $state(10);
  let seatCategoryId = $state('');
  let seatSaving = $state('');

  async function transition(target: string) {
    transitioning = true;
    errorMsg = '';
    successMsg = '';
    try {
      await apiPost(`/admin/events/${eventId}/status`, { status: target }, newIdempotencyKey());
      successMsg = `Status diubah ke ${target}`;
      await queryClient.refetchQueries({ queryKey: ['admin', 'event', eventId] });
      await queryClient.refetchQueries({ queryKey: ['admin', 'events'] });
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal mengubah status';
    } finally {
      transitioning = false;
    }
  }

  async function saveQueueConfig() {
    configSaving = true;
    errorMsg = '';
    successMsg = '';
    try {
      await apiPatch(
        `/admin/events/${eventId}/queue/config`,
        {
          waitingRoomEnabled: waitingRoom,
          admissionRatePerMinute: admissionRate,
          maxActiveAdmissions: maxActive
        },
        newIdempotencyKey()
      );
      successMsg = 'Konfigurasi waiting room tersimpan';
      await queryClient.refetchQueries({ queryKey: ['admin', 'queue-stats', eventId] });
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal menyimpan konfigurasi';
    } finally {
      configSaving = false;
    }
  }

  async function addCategory() {
    catSaving = true;
    errorMsg = '';
    successMsg = '';
    try {
      await apiPost(
        `/admin/events/${eventId}/categories`,
        {
          name: catName,
          priceAmount: catPrice,
          totalQuantity: catQty,
          seatingType: catSeating,
          currency: 'IDR'
        },
        newIdempotencyKey()
      );
      successMsg = 'Kategori ditambahkan';
      catName = '';
      catPrice = 0;
      catQty = 0;
      await queryClient.refetchQueries({ queryKey: ['admin', 'event', eventId] });
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal menambah kategori';
    } finally {
      catSaving = false;
    }
  }

  async function bulkSeats() {
    seatSaving = 'saving';
    errorMsg = '';
    successMsg = '';
    try {
      const rows = seatRows
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean);
      const result = await apiPost<{ created: number }>(
        `/admin/events/${eventId}/seats/bulk`,
        { categoryId: seatCategoryId, section: seatSection, rows, seatsPerRow: seatPerRow },
        newIdempotencyKey()
      );
      successMsg = `${result.created ?? 0} kursi dibuat`;
      seatSaving = '';
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal generate kursi';
      seatSaving = '';
    }
  }
</script>

<main class="mx-auto w-full max-w-6xl px-4 py-10">
  <a href="/admin/events" class="text-sm text-ink/60 hover:text-ink">← Kelola Event</a>

  {#if $query.isLoading}
    <div class="mt-4 flex flex-col gap-4">
      <Skeleton class="h-10 w-1/2" />
      <Skeleton class="h-72 w-full" />
    </div>
  {:else if $query.isError}
    <div class="mt-4 rounded-lg border border-danger/30 bg-danger/10 p-4 text-sm text-danger">
      {$query.error?.message ?? 'Event tidak ditemukan'}
    </div>
  {:else if event}
    <div class="mt-4 flex flex-col gap-8">
      <header class="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 class="font-display text-3xl font-bold text-ink">{event.title}</h1>
          <p class="mt-1 font-mono text-sm text-ink/50">{event.slug}</p>
          <p class="text-sm text-ink/70">{event.venueName}</p>
          <p class="text-xs text-ink/50">
            {formatDateTime(event.eventStartAt)} — {formatDateTime(event.eventEndAt)}
          </p>
        </div>
        <Badge variant="default">{event.status}</Badge>
      </header>

      {#if errorMsg}
        <p class="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger" role="alert">
          {errorMsg}
        </p>
      {/if}
      {#if successMsg}
        <p class="rounded-lg border border-success/40 bg-success/10 p-3 text-sm text-success" role="status">
          {successMsg}
        </p>
      {/if}

      <section aria-labelledby="transition-heading">
        <h2 id="transition-heading" class="mb-3 font-display text-xl font-bold">Transisi Status</h2>
        <div class="flex flex-wrap gap-2">
          {#if validTargets.length === 0}
            <p class="text-sm text-ink/60">Status {event.status} final, tidak ada transisi lagi.</p>
          {/if}
          {#each validTargets as target (target)}
            <Button
              variant={target === 'CANCELLED' ? 'danger' : 'outline'}
              onclick={() => transition(target)}
              disabled={transitioning}
            >
              {event.status} → {target}
            </Button>
          {/each}
        </div>
      </section>

      <section aria-labelledby="queue-heading">
        <h2 id="queue-heading" class="mb-3 font-display text-xl font-bold">Waiting Room</h2>
        {#if stats}
          <div class="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Card><CardContent><div class="p-3"><span class="text-xs text-ink/60">WAITING</span><p class="font-display text-2xl font-bold">{stats.waiting}</p></div></CardContent></Card>
            <Card><CardContent><div class="p-3"><span class="text-xs text-ink/60">ADMITTED AKTIF</span><p class="font-display text-2xl font-bold">{stats.admittedActive}</p></div></CardContent></Card>
            <Card><CardContent><div class="p-3"><span class="text-xs text-ink/60">COMPLETED</span><p class="font-display text-2xl font-bold">{stats.completed}</p></div></CardContent></Card>
            <Card><CardContent><div class="p-3"><span class="text-xs text-ink/60">EXPIRED</span><p class="font-display text-2xl font-bold">{stats.expired}</p></div></CardContent></Card>
          </div>
        {/if}
        <Card>
          <CardContent>
            <div class="flex flex-col gap-4 p-4">
              <label class="flex items-center gap-2 text-sm">
                <input type="checkbox" bind:checked={waitingRoom} class="h-4 w-4" />
                Waiting room aktif
              </label>
              <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <Input label="Admission rate / menit" type="number" min={1} bind:value={admissionRate} />
                <Input label="Max admission aktif" type="number" min={1} bind:value={maxActive} />
              </div>
              <div>
                <Button onclick={saveQueueConfig} loading={configSaving}>Simpan Konfigurasi</Button>
              </div>
            </div>
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="cat-heading">
        <h2 id="cat-heading" class="mb-3 font-display text-xl font-bold">Kategori</h2>
        <div class="overflow-x-auto rounded-lg border border-border">
          <table class="w-full text-sm">
            <thead class="bg-surface text-left text-xs uppercase tracking-wide text-ink/60">
              <tr>
                <th class="px-4 py-2">Nama</th>
                <th class="px-4 py-2">Tipe</th>
                <th class="px-4 py-2">Harga</th>
                <th class="px-4 py-2">Sisa / Total</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              {#each categories as category (category.id)}
                <tr>
                  <td class="px-4 py-2 font-medium">{category.name}</td>
                  <td class="px-4 py-2 text-xs">{category.seatingType}</td>
                  <td class="px-4 py-2">{formatIDR(category.priceAmount)}</td>
                  <td class="px-4 py-2">{category.availableQuantity} / {category.totalQuantity}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>

        <Card class="mt-4">
          <CardContent>
            <form
              class="grid grid-cols-1 gap-4 p-4 sm:grid-cols-5"
              onsubmit={(e) => {
                e.preventDefault();
                void addCategory();
              }}
            >
              <div class="sm:col-span-2">
                <Input label="Nama kategori" bind:value={catName} required />
              </div>
              <Input label="Harga (IDR)" type="number" min={0} bind:value={catPrice} required />
              <Input label="Kuota total" type="number" min={1} bind:value={catQty} required />
              <div class="flex items-end gap-2">
                <select
                  bind:value={catSeating}
                  class="h-10 w-full rounded-md border border-border bg-surface px-3 text-sm"
                  aria-label="Tipe seating"
                >
                  <option value="GENERAL_ADMISSION">General Admission</option>
                  <option value="SEATED">Seated</option>
                </select>
              </div>
              <div class="sm:col-span-5">
                <Button type="submit" loading={catSaving}>Tambah Kategori</Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </section>

      {#if categories.some((c) => c.seatingType === 'SEATED')}
        <section aria-labelledby="seats-heading">
          <h2 id="seats-heading" class="mb-3 font-display text-xl font-bold">Bulk Generate Kursi</h2>
          <Card>
            <CardContent>
              <form
                class="grid grid-cols-1 gap-4 p-4 sm:grid-cols-4"
                onsubmit={(e) => {
                  e.preventDefault();
                  void bulkSeats();
                }}
              >
                <div class="sm:col-span-2">
                  <label class="mb-1 block text-sm font-medium text-ink" for="seat-cat">Kategori</label>
                  <select
                    id="seat-cat"
                    bind:value={seatCategoryId}
                    class="h-10 w-full rounded-md border border-border bg-surface px-3 text-sm"
                  >
                    {#each categories.filter((c) => c.seatingType === 'SEATED') as c (c.id)}
                      <option value={c.id}>{c.name}</option>
                    {/each}
                  </select>
                </div>
                <Input label="Section" bind:value={seatSection} required />
                <Input label="Kursi per baris" type="number" min={1} bind:value={seatPerRow} required />
                <div class="sm:col-span-4">
                  <Input label="Label baris (pisah koma)" bind:value={seatRows} required />
                </div>
                <div class="sm:col-span-4">
                  <Button type="submit" loading={seatSaving === 'saving'} disabled={!seatCategoryId}>
                    Generate Kursi
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </section>
      {/if}
    </div>
  {/if}
</main>
