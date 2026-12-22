/**
 * Supabase Auth integration.
 *
 * Sign-in, sign-up, email verification and password reset all happen in the browser
 * with supabase-js. The browser sends its Supabase access token to this API, and we
 * verify it here with the project's public signing keys (JWKS), so no Supabase call is
 * needed per request. Admin actions (invite, reset email, delete account) use the
 * project's secret key, which only the server has.
 */
import { createClient, type SupabaseClient, type User as SupabaseUser } from '@supabase/supabase-js';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
} from 'jose';

export const supabaseConfig = {
  url: (process.env.SUPABASE_URL ?? '').replace(/\/+$/, ''),
  /** Public key for the browser (sb_publishable_…, or a legacy anon key). Safe to expose. */
  publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY ?? '',
  /** Server-only key for admin actions (sb_secret_…, or a legacy service_role key). Never sent to the browser. */
  secretKey: process.env.SUPABASE_SECRET_KEY ?? '',
  /** Only for projects still on the legacy shared JWT secret (HS256). New projects don't need it. */
  legacyJwtSecret: process.env.SUPABASE_JWT_SECRET ?? '',
  /** Public address of this app, used in email links (confirm, invite, reset). */
  appUrl: (process.env.APP_URL ?? 'http://localhost:5173').replace(/\/+$/, ''),
};

export interface AccessClaims {
  /** Supabase user id */
  sub: string;
  email: string;
  isAnonymous: boolean;
}

// ---------- token verification ----------
let keySet: JWTVerifyGetKey | null = null;
let issuer = '';

/** Tests use their own signing key instead of a real project's. */
export function useTestSigningKeys(jwks: JSONWebKeySet, testIssuer: string) {
  keySet = createLocalJWKSet(jwks);
  issuer = testIssuer;
}

function getKeySet(): JWTVerifyGetKey {
  if (!keySet) {
    if (!supabaseConfig.url) throw new Error('SUPABASE_URL is not set');
    keySet = createRemoteJWKSet(new URL(`${supabaseConfig.url}/auth/v1/.well-known/jwks.json`));
    issuer = `${supabaseConfig.url}/auth/v1`;
  }
  return keySet;
}

/** Verify a Supabase access token. Throws if it's invalid, expired, or not from our project. */
export async function verifyAccessToken(token: string): Promise<AccessClaims> {
  const header = decodeProtectedHeader(token);
  const options = { audience: 'authenticated' };
  let payload;
  if (header.alg === 'HS256') {
    if (!supabaseConfig.legacyJwtSecret) throw new Error('HS256 token but no SUPABASE_JWT_SECRET configured');
    ({ payload } = await jwtVerify(token, new TextEncoder().encode(supabaseConfig.legacyJwtSecret), {
      ...options,
      issuer: `${supabaseConfig.url}/auth/v1`,
    }));
  } else {
    const keys = getKeySet();
    ({ payload } = await jwtVerify(token, keys, { ...options, issuer }));
  }
  if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('Token has no subject');
  return {
    sub: payload.sub,
    email: typeof payload.email === 'string' ? payload.email.toLowerCase() : '',
    isAnonymous: payload.is_anonymous === true,
  };
}

// ---------- admin actions ----------
export interface AuthUserInfo {
  id: string;
  email: string;
  emailConfirmed: boolean;
  /** Joined through an invitation email rather than signing up. */
  invited?: boolean;
  /** Last time they signed in (staying signed in doesn't update it). Null = never. */
  lastSignInAt?: string | null;
}

export interface AuthAdmin {
  /** Create the Supabase account and email an invitation to set a password. Returns the new user id. */
  inviteUser(email: string, redirectTo: string): Promise<{ id: string }>;
  /** Email a password-reset link. */
  sendPasswordReset(email: string, redirectTo: string): Promise<void>;
  /** Delete the Supabase account (they can no longer sign in). */
  deleteUser(authUserId: string): Promise<void>;
  /** null when no such sign-in exists (e.g. it was deleted); throws if Supabase can't be reached. */
  getUser(authUserId: string): Promise<AuthUserInfo | null>;
  /** Every sign-in in the project, across all businesses. Only for the System page. */
  listUsers(): Promise<AuthUserInfo[]>;
}

export class AuthAdminError extends Error {
  constructor(
    message: string,
    public code: 'ALREADY_REGISTERED' | 'NOT_CONFIGURED' | 'FAILED',
  ) {
    super(message);
  }
}

const toAuthUserInfo = (u: SupabaseUser): AuthUserInfo => ({
  id: u.id,
  email: (u.email ?? '').toLowerCase(),
  emailConfirmed: !!u.email_confirmed_at,
  invited: !!u.invited_at,
  lastSignInAt: u.last_sign_in_at ?? null,
});

class SupabaseAuthAdmin implements AuthAdmin {
  private client: SupabaseClient | null = null;

  private get admin() {
    if (!supabaseConfig.url || !supabaseConfig.secretKey) {
      throw new AuthAdminError('Supabase is not configured on the server (SUPABASE_URL / SUPABASE_SECRET_KEY)', 'NOT_CONFIGURED');
    }
    this.client ??= createClient(supabaseConfig.url, supabaseConfig.secretKey, {
      // "implicit": links in emails this server triggers (invites, resets) carry the session in
      // the URL, so they work in any browser. (PKCE links only work in the browser that started them.)
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false, flowType: 'implicit' },
    });
    return this.client;
  }

  async inviteUser(email: string, redirectTo: string) {
    const { data, error } = await this.admin.auth.admin.inviteUserByEmail(email, { redirectTo });
    if (error || !data.user) {
      const exists = error && /already (been )?registered|already exists/i.test(error.message);
      throw new AuthAdminError(
        exists ? `${email} already has an account with this app` : `Couldn't send the invitation: ${error?.message ?? 'unknown error'}`,
        exists ? 'ALREADY_REGISTERED' : 'FAILED',
      );
    }
    return { id: data.user.id };
  }

  async sendPasswordReset(email: string, redirectTo: string) {
    const { error } = await this.admin.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) throw new AuthAdminError(`Couldn't send the reset email: ${error.message}`, 'FAILED');
  }

  async deleteUser(authUserId: string) {
    const { error } = await this.admin.auth.admin.deleteUser(authUserId);
    // Already gone is fine.
    if (error && !/not found/i.test(error.message)) {
      throw new AuthAdminError(`Couldn't delete the sign-in: ${error.message}`, 'FAILED');
    }
  }

  async getUser(authUserId: string) {
    const { data, error } = await this.admin.auth.admin.getUserById(authUserId);
    // "Not found" means the sign-in was deleted; anything else is an outage, not an answer.
    if (error && error.status !== 404) throw new AuthAdminError(`Couldn't reach Supabase Auth: ${error.message}`, 'FAILED');
    if (!data?.user) return null;
    return toAuthUserInfo(data.user);
  }

  async listUsers() {
    const all: AuthUserInfo[] = [];
    const perPage = 1000;
    for (let page = 1; ; page++) {
      const { data, error } = await this.admin.auth.admin.listUsers({ page, perPage });
      if (error) throw new AuthAdminError(`Couldn't reach Supabase Auth: ${error.message}`, 'FAILED');
      all.push(...data.users.map(toAuthUserInfo));
      if (data.users.length < perPage) return all;
    }
  }
}

let authAdmin: AuthAdmin = new SupabaseAuthAdmin();
export const getAuthAdmin = () => authAdmin;
/** Tests swap in a fake that records calls instead of sending email. */
export function setAuthAdmin(admin: AuthAdmin) {
  authAdmin = admin;
}
