import type { Issue, Gap } from '@shift/core';

/**
 * The current Supabase access token, kept up to date by auth.tsx (Supabase refreshes
 * it automatically). Held in memory: supabase-js stores the session itself.
 */
let accessToken: string | null = null;
export const tokenStore = {
  get: () => accessToken,
  set: (t: string | null) => {
    accessToken = t;
  },
};

/** Called when the server says the session is no longer valid (auth.tsx signs out). */
let onUnauthorized: (reason: string) => void = () => {};
export function setUnauthorizedHandler(fn: (reason: string) => void) {
  onUnauthorized = fn;
}

export interface GapWithLabel extends Gap {
  label: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: { code?: string; gaps?: GapWithLabel[]; issues?: Issue[]; requiresConfirmation?: boolean; field?: string } = {},
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.json !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`/api${path}`, {
    ...init,
    headers,
    body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && token) onUnauthorized(data.error ?? 'Please sign in again');
    throw new ApiError(res.status, data.error ?? res.statusText, data);
  }
  return data as T;
}

/** URL for a file download (CSV/ICS/PDF). The token goes in the query because it's a plain link. */
export function downloadUrl(path: string, params: Record<string, string>) {
  const q = new URLSearchParams({ ...params, token: tokenStore.get() ?? '' });
  return `/api${path}?${q}`;
}
