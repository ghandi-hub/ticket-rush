<script lang="ts">
  import { goto } from '$app/navigation';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import CardHeader from '$lib/components/CardHeader.svelte';
  import CardTitle from '$lib/components/CardTitle.svelte';
  import Input from '$lib/components/Input.svelte';
  import { auth } from '$lib/stores/auth.svelte';

  let fullName = $state('');
  let email = $state('');
  let password = $state('');
  let confirmPassword = $state('');

  let nameError = $state('');
  let emailError = $state('');
  let passwordError = $state('');
  let confirmError = $state('');
  let serverError = $state('');
  let pending = $state(false);

  $effect(() => {
    if (auth.isLoggedIn) {
      goto('/dashboard');
    }
  });

  const rules = $derived([
    password.length >= 8,
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^A-Za-z0-9]/.test(password)
  ]);

  const strengthScore = $derived(rules.filter(Boolean).length);

  const strengthLabel = $derived(strengthScore <= 1 ? 'Lemah' : strengthScore <= 3 ? 'Sedang' : 'Kuat');

  function validate(): boolean {
    nameError = '';
    emailError = '';
    passwordError = '';
    confirmError = '';
    let ok = true;
    if (!fullName.trim()) {
      nameError = 'Nama lengkap wajib diisi';
      ok = false;
    }
    if (!email.includes('@')) {
      emailError = 'Format email tidak valid';
      ok = false;
    }
    if (password.length < 8) {
      passwordError = 'Password minimal 8 karakter';
      ok = false;
    }
    if (confirmPassword && password !== confirmPassword) {
      confirmError = 'Konfirmasi password tidak cocok';
      ok = false;
    }
    return ok;
  }

  async function handleSubmit() {
    serverError = '';
    if (!validate()) return;
    pending = true;
    try {
      await auth.register(fullName.trim(), email, password);
      await goto('/dashboard');
    } catch (err) {
      serverError = err instanceof Error ? err.message : 'Terjadi kesalahan. Coba lagi.';
    } finally {
      pending = false;
    }
  }
</script>

<svelte:head><title>Daftar - TicketRush</title></svelte:head>

<main class="mx-auto flex w-full max-w-md flex-col justify-center px-4 py-16">
  <Card>
    <CardHeader>
      <CardTitle class="text-2xl">Daftar</CardTitle>
    </CardHeader>
    <CardContent>
      <form
        class="flex flex-col gap-4"
        onsubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        {#if serverError}
          <div class="rounded-lg bg-danger/10 p-3 text-sm text-danger" role="alert">
            {serverError}
          </div>
        {/if}

        <Input label="Nama Lengkap" name="fullName" bind:value={fullName} error={nameError} />
        <Input label="Email" type="email" name="email" bind:value={email} error={emailError} />

        <div class="flex flex-col gap-1.5">
          <Input
            label="Password"
            type="password"
            name="password"
            bind:value={password}
            error={passwordError}
          />
          <div class="flex gap-1" aria-hidden="true">
            {#each rules as met, i (i)}
              <span
                class="h-1.5 flex-1 rounded-full {met ? 'bg-success' : 'bg-border'}"
              ></span>
            {/each}
          </div>
          <p class="text-xs text-ink/70">
            Kekuatan: <span class="font-medium text-ink">{strengthLabel}</span>
          </p>
        </div>

        <Input
          label="Konfirmasi Password"
          type="password"
          name="confirmPassword"
          bind:value={confirmPassword}
          error={confirmError}
        />

        <Button type="submit" class="w-full" loading={pending} disabled={pending}>Daftar</Button>
      </form>

      <p class="mt-4 text-center text-sm text-ink/70">
        Sudah punya akun?
        <a href="/login" class="font-medium text-primary hover:underline">Masuk</a>
      </p>
    </CardContent>
  </Card>
</main>
