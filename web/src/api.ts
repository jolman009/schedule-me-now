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

/**
 * Download a file (CSV/ICS/PDF) from the API.
 *
 * The sign-in token goes in the Authorization header, like every other API call,
 * never in the URL: URLs end up in browser history and server logs, where a token
 * could be copied and reused. So instead of a plain link we fetch the file ourselves,
 * then hand it to the browser to save.
 */
export async function downloadFile(path: string, params: Record<string, string>) {
  const headers: Record<string, string> = {};
  const token = tokenStore.get();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api${path}?${new URLSearchParams(params)}`, { headers });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && token) onUnauthorized(data.error ?? 'Please sign in again');
    throw new ApiError(res.status, data.error ?? res.statusText, data);
  }
  const blob = await res.blob();
  // The server names the file in its Content-Disposition header, e.g. attachment; filename="schedule.pdf".
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'download';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser a moment to start the save before freeing the file from memory.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
