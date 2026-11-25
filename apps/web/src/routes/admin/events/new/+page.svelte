<script lang="ts">
  import { goto } from '$app/navigation';
  import { apiPost, ApiError } from '$lib/api';
  import { newIdempotencyKey } from '$lib/idempotency';
  import Button from '$lib/components/Button.svelte';
  import Input from '$lib/components/Input.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';

  let slug = $state('');
  let title = $state('');
  let description = $state('');
  let venueName = $state('');
  let venueAddress = $state('');
  let bannerUrl = $state('');
  let eventStartAt = $state('');
  let eventEndAt = $state('');
  let queueOpenAt = $state('');
  let saleStartAt = $state('');
  let saleEndAt = $state('');
  let waitingRoom = $state(true);
  let admissionRate = $state(60);
  let maxActive = $state(100);
  let admissionWindow = $state(900);
  let maxTickets = $state(4);
  let saving = $state(false);
  let errorMsg = $state('');

  async function submit() {
    saving = true;
    errorMsg = '';
    try {
      const result = await apiPost<{ event: { id: string } }>(
        '/admin/events',
        {
          slug,
          title,
          description: description || undefined,
          venueName,
          venueAddress: venueAddress || undefined,
          bannerUrl: bannerUrl || undefined,
          eventStartAt: new Date(eventStartAt).toISOString(),
          eventEndAt: new Date(eventEndAt).toISOString(),
          queueOpenAt: new Date(queueOpenAt).toISOString(),
          saleStartAt: new Date(saleStartAt).toISOString(),
          saleEndAt: new Date(saleEndAt).toISOString(),
          waitingRoomEnabled: waitingRoom,
          admissionRatePerMinute: admissionRate,
          maxActiveAdmissions: maxActive,
          admissionWindowSeconds: admissionWindow,
          maxTicketsPerUser: maxTickets
        },
        newIdempotencyKey()
      );
      await goto(`/admin/events/${result.event.id}`);
    } catch (err) {
      errorMsg = err instanceof ApiError ? err.message : 'Gagal membuat event';
    } finally {
      saving = false;
    }
  }
</script>

<main class="mx-auto w-full max-w-3xl px-4 py-10">
  <a href="/admin/events" class="text-sm text-ink/60 hover:text-ink">← Kelola Event</a>

  <header class="mb-6 mt-4 flex flex-col gap-2">
    <h1 class="font-display text-3xl font-bold text-ink">Buat Event Baru</h1>
    <p class="text-sm text-ink/70">Event dibuat sebagai DRAFT, lalu dipublikasikan dari halaman detail.</p>
  </header>

  <Card>
    <CardContent>
      <form
        class="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2"
        onsubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Input label="Slug" bind:value={slug} required placeholder="world-tour-jakarta-2026" />
        <Input label="Judul" bind:value={title} required />
        <Input label="Nama venue" bind:value={venueName} required />
        <Input label="Alamat venue" bind:value={venueAddress} />
        <Input label="Banner URL" bind:value={bannerUrl} />
        <Input label="Deskripsi" bind:value={description} />

        <Input label="Event mulai" type="datetime-local" bind:value={eventStartAt} required />
        <Input label="Event selesai" type="datetime-local" bind:value={eventEndAt} required />
        <Input label="Antrean buka" type="datetime-local" bind:value={queueOpenAt} required />
        <Input label="Penjualan mulai" type="datetime-local" bind:value={saleStartAt} required />
        <Input label="Penjualan selesai" type="datetime-local" bind:value={saleEndAt} required />

        <label class="flex items-center gap-2 self-end pb-2 text-sm">
          <input type="checkbox" bind:checked={waitingRoom} class="h-4 w-4" />
          Waiting room aktif
        </label>

        {#if waitingRoom}
          <Input label="Admission rate / menit" type="number" min={1} bind:value={admissionRate} />
          <Input label="Max admission aktif" type="number" min={1} bind:value={maxActive} />
          <Input label="Window admission (detik)" type="number" min={60} bind:value={admissionWindow} />
        {/if}

        <Input label="Max tiket per user" type="number" min={1} bind:value={maxTickets} />

        {#if errorMsg}
          <p class="sm:col-span-2 rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger" role="alert">
            {errorMsg}
          </p>
        {/if}

        <div class="flex justify-end gap-2 sm:col-span-2">
          <Button type="button" variant="outline" onclick={() => goto('/admin/events')}>Batal</Button>
          <Button type="submit" loading={saving}>Buat Event</Button>
        </div>
      </form>
    </CardContent>
  </Card>
</main>
