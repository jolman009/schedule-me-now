/**
 * Test stand-ins for Supabase Auth:
 *  - a locally generated signing key, so tests can mint real, verifiable access tokens
 *    exactly like Supabase's (ES256, audience "authenticated", issuer …/auth/v1);
 *  - a fake admin API that records invitations, reset emails and deletions.
 */
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { setAuthAdmin, useTestSigningKeys, type AuthAdmin, type AuthUserInfo, AuthAdminError } from '../src/supabase';

export const TEST_ISSUER = 'https://test-project.supabase.co/auth/v1';
const KID = 'test-key-1';

const { publicKey, privateKey } = await generateKeyPair('ES256');
const jwk = { ...(await exportJWK(publicKey)), kid: KID, alg: 'ES256', use: 'sig' };
useTestSigningKeys({ keys: [jwk] }, TEST_ISSUER);

/** A Supabase-style access token for this user id. */
export async function tokenFor(
  sub: string,
  email: string,
  opts: { isAnonymous?: boolean; expiresIn?: string; issuer?: string; audience?: string; key?: CryptoKey } = {},
) {
  return new SignJWT({ email, role: 'authenticated', is_anonymous: opts.isAnonymous ?? false })
    .setProtectedHeader({ alg: 'ES256', kid: KID, typ: 'JWT' })
    .setSubject(sub)
    .setIssuer(opts.issuer ?? TEST_ISSUER)
    .setAudience(opts.audience ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn ?? '1h')
    .sign(opts.key ?? privateKey);
}

/** A signing key Supabase doesn't know about (for "forged token" tests). */
export const strangerKey = (await generateKeyPair('ES256')).privateKey;

export class FakeAuthAdmin implements AuthAdmin {
  users = new Map<string, AuthUserInfo>();
  invites: { email: string; redirectTo: string; id: string }[] = [];
  resets: { email: string; redirectTo: string }[] = [];
  deleted: string[] = [];

  /** Pretend a person signed up (and verified their email) with Supabase directly. */
  addUser(id: string, email: string, emailConfirmed = true) {
    this.users.set(id, { id, email: email.toLowerCase(), emailConfirmed });
  }

  async inviteUser(email: string, redirectTo: string) {
    if ([...this.users.values()].some((u) => u.email === email)) {
      throw new AuthAdminError(`${email} already has an account with this app`, 'ALREADY_REGISTERED');
    }
    const id = `fake-auth-${crypto.randomUUID()}`;
    this.users.set(id, { id, email, emailConfirmed: false });
    this.invites.push({ email, redirectTo, id });
    return { id };
  }

  async sendPasswordReset(email: string, redirectTo: string) {
    this.resets.push({ email, redirectTo });
  }

  async deleteUser(authUserId: string) {
    this.users.delete(authUserId);
    this.deleted.push(authUserId);
  }

  async listUsers() {
    return [...this.users.values()];
  }

  async getUser(authUserId: string) {
    return this.users.get(authUserId) ?? null;
  }
}

export const fakeAdmin = new FakeAuthAdmin();
setAuthAdmin(fakeAdmin);

/** Tokens for the seeded Demo Business accounts (see prisma/seed.ts). */
export const demoToken = (key: string) => tokenFor(`demo-auth-${key}`, key === 'supervisor' ? 'supervisor@example.com' : `${key}@example.com`);
