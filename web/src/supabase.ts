import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * The browser's Supabase client. Its settings (project URL and publishable key, both
 * public) come from our server at runtime, so the same build works in every environment.
 */
let client: Promise<SupabaseClient> | null = null;

/** Switches the server sends with the settings above. Filled in before any sign-in page shows. */
export const publicSettings = { googleSignIn: false };

export function getSupabase(): Promise<SupabaseClient> {
  client ??= fetch('/api/public-config')
    .then((r) => r.json())
    .then((cfg: { supabaseUrl: string; supabasePublishableKey: string; googleSignIn?: boolean }) => {
      publicSettings.googleSignIn = cfg.googleSignIn === true;
      if (!cfg.supabaseUrl || !cfg.supabasePublishableKey) {
        throw new Error('Sign-in is not configured on the server yet (SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY).');
      }
      return createClient(cfg.supabaseUrl, cfg.supabasePublishableKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          // Picks up the session from email links (confirm sign-up, invitation, password reset)
          // and from Google.
          detectSessionInUrl: true,
          // Invitation and reset emails are sent by our server, so their links must work in
          // any browser: the implicit flow carries the session in the link itself.
          flowType: 'implicit',
        },
      });
    });
  client.catch(() => {
    client = null; // allow a retry after a network error
  });
  return client;
}

/** Where email links should send people back to (this site). */
export const appOrigin = () => window.location.origin;
