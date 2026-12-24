import { appOrigin, getSupabase } from './supabase';

/**
 * "Continue with Google". The browser goes to Google (through Supabase) and comes back to this site
 * signed in, or with an error in the address (for example when the person cancels).
 */

/** Set just before leaving for Google from an invitation, so cancelling can return to it. */
const FROM_INVITE = 'google-from-invite';

export interface GoogleReturn {
  /** What went wrong at Google, in plain words, or null. */
  error: string | null;
  /** They left from "Choose your password" on an invitation and didn't finish at Google. */
  backToInvite: boolean;
}

/**
 * Read (and clear) what Google sent back. Runs once, before supabase-js and the router look at the
 * address. Only our two return pages count: expired email links also put errors in the address.
 */
export function readGoogleReturn(): GoogleReturn {
  let fromInvite = false;
  try {
    fromInvite = sessionStorage.getItem(FROM_INVITE) === '1';
    sessionStorage.removeItem(FROM_INVITE);
  } catch {
    /* storage unavailable */
  }
  const { pathname, search, hash } = window.location;
  const params = new URLSearchParams(`${search.slice(1)}&${hash.slice(1)}`);
  const failed = params.has('error') && (pathname === '/signin' || (pathname === '/accept-invite' && fromInvite));
  if (!failed) return { error: null, backToInvite: false };

  window.history.replaceState(window.history.state, '', pathname);
  return {
    error:
      params.get('error') === 'access_denied'
        ? 'Google sign-in was cancelled.'
        : 'Google sign-in didn’t work. Please try again, or use your email and password.',
    backToInvite: fromInvite,
  };
}

/** Leave for Google. Only returns if something went wrong before leaving. */
export async function startGoogleSignIn(from: 'signin' | 'invite') {
  const sb = await getSupabase();
  try {
    if (from === 'invite') sessionStorage.setItem(FROM_INVITE, '1');
    else sessionStorage.removeItem(FROM_INVITE);
  } catch {
    /* storage unavailable */
  }
  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: `${appOrigin()}${from === 'invite' ? '/accept-invite' : '/signin'}`,
      // Always ask which Google account: people often have a personal one and a work one.
      queryParams: { prompt: 'select_account' },
    },
  });
  if (error) throw error;
}
