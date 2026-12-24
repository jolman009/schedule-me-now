import { createContext, useCallback, useContext, useEffect, useRef, useState, ReactNode } from 'react';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { api, setUnauthorizedHandler, tokenStore } from './api';
import { readGoogleReturn } from './googleSignIn';
import { turnOffForSignOut } from './push';
import { getSupabase } from './supabase';
import { setBusinessTz, setBusinessWeekStart } from './time';
import type { User } from './types';

/**
 * Sign-in state:
 *  - signed out                    → landing / sign-in pages
 *  - signed in, no business yet    → "set up your business" (or: invited link still loading)
 *  - signed in to a business       → the app
 * plus `recovery`: the person arrived from a password-reset or invitation link and must
 * choose a password before continuing.
 */
interface AuthState {
  loading: boolean;
  configError: string | null;
  session: Session | null;
  user: User | null;
  email: string | null;
  needsOnboarding: boolean;
  recovery: 'reset' | 'invite' | null;
  /** Why "Continue with Google" didn't finish, shown once on the page they return to. */
  googleError: string | null;
  clearGoogleError: () => void;
  refreshMe: () => Promise<void>;
  setUser: (u: User) => void;
  clearRecovery: () => void;
  signOut: (reason?: string) => Promise<void>;
}

/** Back from Google? Read once as the page loads, before the router and supabase-js use the address. */
const googleReturn = readGoogleReturn();

const AuthContext = createContext<AuthState>(null!);

/** Which email link (if any) brought the person here: read before supabase-js clears the URL. */
function linkTypeFromUrl(): 'reset' | 'invite' | null {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const type = params.get('type');
  if (type === 'recovery') return 'reset';
  if (type === 'invite' || googleReturn.backToInvite) return 'invite';
  return null;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUserState] = useState<User | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);
  const [recovery, setRecovery] = useState<'reset' | 'invite' | null>(() => linkTypeFromUrl());
  const [googleError, setGoogleError] = useState(googleReturn.error);
  const lastToken = useRef<string | null>(null);

  const setUser = useCallback((u: User) => {
    setBusinessTz(u.tz);
    setBusinessWeekStart(u.weekStartsOn);
    setUserState(u);
    setNeedsOnboarding(false);
  }, []);

  const refreshMe = useCallback(async () => {
    if (!tokenStore.get()) {
      setUserState(null);
      setNeedsOnboarding(false);
      return;
    }
    const me = await api<{ user: User | null; email?: string; needsOnboarding?: boolean }>('/auth/me');
    if (me.user) setUser(me.user);
    else {
      setUserState(null);
      setEmail(me.email ?? null);
      setNeedsOnboarding(!!me.needsOnboarding);
    }
  }, [setUser]);

  const signOut = useCallback(async (reason?: string) => {
    if (reason) {
      try {
        sessionStorage.setItem('signed-out-reason', reason);
      } catch {
        /* storage unavailable */
      }
    }
    // Stop this device's alerts for this person while the sign-in still works. Not after an
    // expired session (a reason is given): the request would fail and sign out again.
    if (!reason) await turnOffForSignOut();
    // End the session on the server (waiting at most a few seconds), then always clear the
    // saved sign-in in this browser before showing the signed-out pages, so a quick reload
    // can't restore it.
    try {
      const sb = await getSupabase();
      await Promise.race([sb.auth.signOut().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
      await sb.auth.signOut({ scope: 'local' }).catch(() => {});
    } catch {
      /* not configured */
    }
    tokenStore.set(null);
    lastToken.current = null;
    setUserState(null);
    setNeedsOnboarding(false);
    setSession(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler((reason) => void signOut(reason));
    let unsubscribe = () => {};
    let cancelled = false;

    const apply = async (event: AuthChangeEvent | 'INITIAL', s: Session | null) => {
      if (event === 'PASSWORD_RECOVERY') setRecovery('reset');
      setSession(s);
      setEmail(s?.user.email ?? null);
      const token = s?.access_token ?? null;
      tokenStore.set(token);
      // Only re-ask "who am I" when the person changes, not on every hourly token refresh.
      const personChanged = (s?.user.id ?? null) !== lastToken.current;
      lastToken.current = s?.user.id ?? null;
      if (personChanged || event === 'USER_UPDATED') {
        try {
          await refreshMe();
        } catch {
          /* handled by the 401 handler */
        }
      }
    };

    getSupabase()
      .then(async (sb) => {
        const { data } = await sb.auth.getSession();
        if (cancelled) return;
        await apply('INITIAL', data.session);
        const { data: sub } = sb.auth.onAuthStateChange((event, s) => {
          // supabase-js asks not to await other Supabase calls inside this callback.
          setTimeout(() => void apply(event, s), 0);
        });
        unsubscribe = () => sub.subscription.unsubscribe();
      })
      .catch((e: Error) => setConfigError(e.message))
      .finally(() => !cancelled && setLoading(false));

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [refreshMe, signOut]);

  return (
    <AuthContext.Provider
      value={{
        loading,
        configError,
        session,
        user,
        email,
        needsOnboarding,
        recovery,
        googleError,
        clearGoogleError: () => setGoogleError(null),
        refreshMe,
        setUser,
        clearRecovery: () => setRecovery(null),
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
