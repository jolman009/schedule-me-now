import type { Issue, Gap } from '@shift/core';

const TOKEN_KEY = 'shift-token';

export const tokenStore = {
  get: () => {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  },
  set: (t: string | null) => {
    try {
      if (t) localStorage.setItem(TOKEN_KEY, t);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* storage unavailable */
    }
  },
};

export interface GapWithLabel extends Gap {
  label: string;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: { code?: string; gaps?: GapWithLabel[]; issues?: Issue[]; requiresConfirmation?: boolean } = {},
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
    if (res.status === 401 && token) {
      tokenStore.set(null);
      try {
        sessionStorage.setItem('signed-out-reason', data.error ?? 'Please sign in again');
      } catch {
        /* storage unavailable */
      }
      window.location.assign('/login');
    }
    throw new ApiError(res.status, data.error ?? res.statusText, data);
  }
  return data as T;
}

/** URL for a file download (CSV/ICS/PDF). Token goes in the query because it's a plain link. */
export function downloadUrl(path: string, params: Record<string, string>) {
  const q = new URLSearchParams({ ...params, token: tokenStore.get() ?? '' });
  return `/api${path}?${q}`;
}
