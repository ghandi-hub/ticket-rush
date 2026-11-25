<script lang="ts">
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import Button from '$lib/components/Button.svelte';
  import Card from '$lib/components/Card.svelte';
  import CardContent from '$lib/components/CardContent.svelte';
  import CardHeader from '$lib/components/CardHeader.svelte';
  import CardTitle from '$lib/components/CardTitle.svelte';
  import Input from '$lib/components/Input.svelte';
  import { auth } from '$lib/stores/auth.svelte';

  let email = $state('');
  let password = $state('');
  let emailError = $state('');
  let passwordError = $state('');
  let serverError = $state('');
  let pending = $state(false);

  const redirectParam = $derived(page.url.searchParams.get('redirect'));

  $effect(() => {
    if (auth.isLoggedIn) {
      goto('/dashboard');
    }
  });

  function validate(): boolean {
    emailError = '';
    passwordError = '';
    let ok = true;
    if (!email.includes('@')) {
      emailError = 'Format email tidak valid';
      ok = false;
    }
    if (password.length < 8) {
      passwordError = 'Password minimal 8 karakter';
      ok = false;
    }
    return ok;
  }

  async function handleSubmit() {
    serverError = '';
    if (!validate()) return;
    pending = true;
    try {
      await auth.login(email, password);
      await goto(redirectParam || '/dashboard');
    } catch (err) {
      serverError = err instanceof Error ? err.message : 'Terjadi kesalahan. Coba lagi.';
    } finally {
      pending = false;
    }
  }
</script>

<svelte:head><title>Masuk - TicketRush</title></svelte:head>

<main class="mx-auto flex w-full max-w-md flex-col justify-center px-4 py-16">
  <Card>
    <CardHeader>
      <CardTitle class="text-2xl">Masuk</CardTitle>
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

        <Input label="Email" type="email" name="email" bind:value={email} error={emailError} />
        <Input
          label="Password"
          type="password"
          name="password"
          bind:value={password}
          error={passwordError}
        />

        <Button type="submit" class="w-full" loading={pending} disabled={pending}>Masuk</Button>
      </form>

      <p class="mt-4 text-center text-sm text-ink/70">
        Belum punya akun?
        <a href="/register" class="font-medium text-primary hover:underline">Daftar</a>
      </p>
    </CardContent>
  </Card>
</main>
