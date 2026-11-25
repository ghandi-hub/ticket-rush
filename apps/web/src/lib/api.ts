import { API_BASE } from './config';

export class ApiError extends Error {
  code: string;
  statusCode: number;
  requestId?: string;

  constructor(message: string, code: string, statusCode: number, requestId?: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.statusCode = statusCode;
    this.requestId = requestId;
  }
}

interface FetchApiOptions {
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
  admissionToken?: string;
  signal?: AbortSignal;
}

interface Envelope<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

export async function fetchApi<T>(path: string, opts: FetchApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'TicketRush'
  };
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  if (opts.admissionToken) headers['x-admission-token'] = opts.admissionToken;

  const res = await fetch(`${API_BASE}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    credentials: 'include',
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal
  });

  let payload: Envelope<T>;
  try {
    payload = (await res.json()) as Envelope<T>;
  } catch {
    throw new ApiError('Respons server tidak valid', 'INVALID_RESPONSE', res.status);
  }

  if (!res.ok || !payload.success) {
    const err = payload.error;
    throw new ApiError(
      err?.message ?? 'Terjadi kesalahan',
      err?.code ?? 'UNKNOWN_ERROR',
      res.status,
      err?.requestId
    );
  }

  return payload.data as T;
}

export async function apiGetBlob(path: string): Promise<Blob> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'GET',
    headers: { 'X-Requested-With': 'TicketRush' },
    credentials: 'include'
  });
  if (!res.ok) {
    let message = 'Gagal mengunduh berkas';
    try {
      const payload = (await res.json()) as Envelope<unknown>;
      if (payload.error?.message) message = payload.error.message;
    } catch {
      // Non-JSON error body; keep the generic message.
    }
    throw new ApiError(message, 'DOWNLOAD_FAILED', res.status);
  }
  return res.blob();
}

export function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  return fetchApi<T>(path, { method: 'GET', signal });
}

export function apiPost<T>(
  path: string,
  body?: unknown,
  idempotencyKey?: string,
  admissionToken?: string
): Promise<T> {
  return fetchApi<T>(path, { method: 'POST', body, idempotencyKey, admissionToken });
}

export function apiPatch<T>(path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  return fetchApi<T>(path, { method: 'PATCH', body, idempotencyKey });
}

export function apiPut<T>(path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  return fetchApi<T>(path, { method: 'PUT', body, idempotencyKey });
}

export function apiDelete<T>(path: string, idempotencyKey?: string): Promise<T> {
  return fetchApi<T>(path, { method: 'DELETE', idempotencyKey });
}
