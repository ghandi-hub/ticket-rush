<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { onMount } from 'svelte';
  import { apiGet, apiPost, apiDelete, ApiError } from '$lib/api';
  import { newIdempotencyKey } from '$lib/idempotency';
  import { auth } from '$lib/stores/auth.svelte';
  import { formatDuration, secondsUntil } from '$lib/utils/format';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import Badge from '$lib/components/Badge.svelte';
  import Skeleton from '$lib/components/Skeleton.svelte';

  const eventId = $derived(page.params.eventId as string);

  interface QueueEntry {
    id: string;
    eventId: string;
    queueNumber: number;
    queueToken: string;
    status: 'WAITING' | 'ADMITTED' | 'EXPIRED' | 'LEFT' | 'COMPLETED';
    positionAhead: number;
    estimatedWaitSeconds: number;
    joinedAt: string;
  }

  interface Admission {
    id: string;
    admissionToken: string;
    status: string;
    expiresAt: string;
  }

  interface QueueStatus {
    queueEntry: QueueEntry;
    admission: Admission | null;
  }

  const queryClient = useQueryClient();

  let joinError = $state('');
  let joining = $state(false);
  let leaving = $state(false);
  let showLeaveModal = $state(false);
  let now = $state(Date.now());

  const statusQuery = createQuery<QueueStatus, ApiError>({
    queryKey: ['queue', eventId],
    queryFn: () => apiGet<QueueStatus>(`/events/${eventId}/queue/status`),
    retry: false,
    refetchInterval: (q) => (q.state.data?.queueEntry.status === 'ADMITTED' ? false : 5000)
  });

  const statusData = $derived($statusQuery);
  const entry = $derived(statusData.data?.queueEntry);
  const admission = $derived(statusData.data?.admission);
  const isAdmitted = $derived(entry?.status === 'ADMITTED');
  const admissionRemaining = $derived(
    admission ? Math.max(0, Math.floor((new Date(admission.expiresAt).getTime() - now) / 1000)) : 0
  );

  onMount(() => {
    if (!auth.currentUser) {
      void auth.fetchMe();
    }
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });

  // Polling is the transport here: the API exposes no Socket.IO gateway, so the
  // 5s refetchInterval above is the live-update channel.
  async function join() {
    joining = true;
    joinError = '';
    try {
      await apiPost(`/events/${eventId}/queue/join`, {}, newIdempotencyKey());
      await queryClient.invalidateQueries({ queryKey: ['queue', eventId] });
    } catch (err) {
      joinError = err instanceof ApiError ? err.message : 'Gagal masuk antrean';
    } finally {
      joining = false;
    }
  }

  async function leave() {
    leaving = true;
    try {
      await apiDelete(`/events/${eventId}/queue/leave`);
      showLeaveModal = false;
      await queryClient.invalidateQueries({ queryKey: ['queue', eventId] });
    } catch (err) {
      joinError = err instanceof ApiError ? err.message : 'Gagal keluar antrean';
    } finally {
      leaving = false;
    }
  }

  function goToSelect() {
    if (admission) {
      sessionStorage.setItem(`admission:${eventId}`, admission.admissionToken);
      sessionStorage.setItem(`admissionExpires:${eventId}`, admission.expiresAt);
    }
    goto(`/events/${eventId}/select`);
  }
</script>

<main class="mx-auto w-full max-w-2xl px-4 py-10">
  {#if $statusQuery.isLoading}
    <div class="flex flex-col gap-4">
      <Skeleton class="h-10 w-2/3" />
      <Skeleton class="h-40 w-full" />
    </div>
  {:else if $statusQuery.isError && !($statusQuery.error instanceof ApiError && $statusQuery.error.statusCode === 404)}
    <div class="flex flex-col items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 p-4">
      <p class="text-sm text-danger">
        Gagal memuat status antrean: {$statusQuery.error?.message ?? 'Terjadi kesalahan'}
      </p>
      <Button variant="outline" size="sm" onclick={() => queryClient.refetchQueries({ queryKey: ["queue", eventId] })}>Coba Lagi</Button>
    </div>
  {:else if entry}
    <div class="flex flex-col gap-6">
      <header class="flex flex-col gap-2">
        <h1 class="font-display text-3xl font-bold text-ink">Ruang Tunggu</h1>
        <p class="text-sm text-ink/70">
          Posisi antreanmu tersimpan di server. Kamu boleh menutup halaman ini dan kembali nanti.
        </p>
      </header>

      {#if isAdmitted && admission}
        <div class="flex flex-col gap-4 rounded-lg border-2 border-accent bg-accent/10 p-6">
          <div class="flex items-center justify-between gap-3">
            <h2 class="font-display text-2xl font-bold text-ink">Giliranmu sudah tiba</h2>
            <Badge variant="default">ADMITTED</Badge>
          </div>
          <p class="text-ink" aria-live="polite">
            Waktu memilih tersisa <strong>{formatDuration(admissionRemaining)}</strong>.
          </p>
          <Button size="lg" onclick={goToSelect}>Masuk ke Pemilihan Kursi</Button>
        </div>
      {:else}
        <Card>
          <CardContent>
            <div class="flex flex-col gap-5 p-2">
              <div class="flex items-baseline gap-3">
                <span class="font-display text-5xl font-bold text-primary">
                  #{entry.queueNumber}
                </span>
                <span class="text-sm text-ink/70">nomor antreanmu</span>
              </div>

              <dl class="grid grid-cols-2 gap-4">
                <div>
                  <dt class="text-xs uppercase tracking-wide text-ink/60">Orang di depan</dt>
                  <dd class="text-lg font-semibold">{entry.positionAhead}</dd>
                </div>
                <div>
                  <dt class="text-xs uppercase tracking-wide text-ink/60">Estimasi tunggu</dt>
                  <dd class="text-lg font-semibold" aria-live="polite">
                    {entry.estimatedWaitSeconds > 0
                      ? `± ${Math.ceil(entry.estimatedWaitSeconds / 60)} menit`
                      : 'Sebentar lagi'}
                  </dd>
                </div>
              </dl>

              <div class="flex items-center justify-between border-t border-border pt-3 text-xs text-ink/60">
                <span>Diperbarui otomatis setiap 5 detik</span>
                <span>Masuk: {new Date(entry.joinedAt).toLocaleTimeString('id-ID')}</span>
              </div>
            </div>
          </CardContent>
        </Card>
      {/if}

      {#if joinError}
        <p class="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
          {joinError}
        </p>
      {/if}

      <div class="flex flex-wrap gap-3">
        <Button variant="outline" onclick={() => (showLeaveModal = true)}>Keluar dari Antrean</Button>
        <Button variant="ghost" onclick={() => queryClient.refetchQueries({ queryKey: ["queue", eventId] })}>Perbarui Status</Button>
      </div>
    </div>
  {:else}
    <Card>
      <CardContent>
        <div class="flex flex-col items-start gap-4 p-2">
          <h1 class="font-display text-2xl font-bold text-ink">Belum masuk antrean</h1>
          <p class="text-sm text-ink/70">
            Kamu belum bergabung ke antrean event ini. Masuk antrean untuk mendapatkan giliran memilih tiket.
          </p>
          <Button onclick={join} loading={joining}>Masuk Antrean</Button>
          {#if joinError}
            <p class="text-sm text-danger">{joinError}</p>
          {/if}
        </div>
      </CardContent>
    </Card>
  {/if}
</main>

{#if showLeaveModal}
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4"
    role="presentation"
    onclick={(e) => e.target === e.currentTarget && (showLeaveModal = false)}
    onkeydown={(e) => e.key === 'Escape' && (showLeaveModal = false)}
  >
    <div
      class="w-full max-w-sm rounded-lg border border-border bg-surface p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="leave-title"
      tabindex="-1"
    >
      <h2 id="leave-title" class="font-display text-xl font-bold">Keluar dari antrean?</h2>
      <p class="mt-2 text-sm text-ink/70">
        Nomor antreanmu akan hilang. Kamu harus mengantre ulang dari belakang.
      </p>
      <div class="mt-5 flex justify-end gap-2">
        <Button variant="outline" onclick={() => (showLeaveModal = false)}>Batal</Button>
        <Button variant="danger" onclick={leave} loading={leaving}>Ya, keluar</Button>
      </div>
    </div>
  </div>
{/if}
