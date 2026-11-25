import { apiGet, apiPost } from '../api';

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: 'USER' | 'ADMIN';
  createdAt?: string;
}

class AuthStore {
  currentUser = $state<User | null>(null);
  loading = $state(false);
  /** True once /auth/me has resolved (successfully or not). Route guards must
   * wait for this, otherwise a hard reload redirects before the session loads. */
  initialized = $state(false);

  isLoggedIn = $derived(this.currentUser !== null);

  async fetchMe(): Promise<User | null> {
    this.loading = true;
    try {
      const data = await apiGet<{ user: User }>('/auth/me');
      this.currentUser = data.user;
      return data.user;
    } catch (err) {
      if (err instanceof Error && 'statusCode' in err && (err as { statusCode: number }).statusCode === 401) {
        this.currentUser = null;
      } else {
        throw err;
      }
      return null;
    } finally {
      this.loading = false;
      this.initialized = true;
    }
  }

  async login(email: string, password: string): Promise<User> {
    const data = await apiPost<{ user: User }>('/auth/login', { email, password });
    this.currentUser = data.user;
    return data.user;
  }

  async register(name: string, email: string, password: string): Promise<User> {
    const data = await apiPost<{ user: User }>('/auth/register', {
      fullName: name,
      email,
      password
    });
    this.currentUser = data.user;
    return data.user;
  }

  async logout(): Promise<void> {
    await apiPost('/auth/logout');
    this.currentUser = null;
  }
}

export const auth = new AuthStore();
