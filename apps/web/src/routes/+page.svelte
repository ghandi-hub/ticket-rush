<script lang="ts">
  import { onMount } from 'svelte';

  let ready = $state(false);

  onMount(() => {
    ready = true;
  });
</script>

<main class="flex min-h-screen flex-col items-center justify-center gap-4">
  <h1 class="font-display text-4xl font-bold text-primary">TicketRush</h1>
  <p class="text-sm text-ink/70">{ready ? 'Memuat...' : '...'}</p>
</main>
