/**
 * Start-up check of the server's settings (environment variables).
 *
 * Run once before the server starts listening. A missing or malformed setting stops the
 * server with a message that names it, instead of failing later on a real request
 * (for example, the first sign-in or the first invitation email).
 *
 * Messages never include a setting's value: several of them are secrets.
 * Every setting is described in docs/environment.md.
 */
import { IANAZone } from 'luxon';
import { LOG_LEVELS } from './logging';

export interface SettingsReport {
  /** Problems that stop the server. */
  errors: string[];
  /** Problems worth fixing that don't stop it. */
  warnings: string[];
}

type Env = Record<string, string | undefined>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Looks like a Supabase secret key: sb_secret_… or a legacy JWT whose role is service_role. */
function looksSecret(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true;
  return jwtRole(key) === 'service_role';
}

/** Looks like a Supabase browser key: sb_publishable_… or a legacy JWT whose role is anon. */
function looksPublishable(key: string): boolean {
  if (key.startsWith('sb_publishable_')) return true;
  return jwtRole(key) === 'anon';
}

function jwtRole(token: string): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return typeof payload?.role === 'string' ? payload.role : undefined;
  } catch {
    return undefined;
  }
}

export function checkSettings(env: Env = process.env): SettingsReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const production = env.NODE_ENV === 'production';
  const get = (name: string) => (env[name] ?? '').trim();

  // ---- database ----
  const db = get('DATABASE_URL');
  if (!db) errors.push('DATABASE_URL is missing. It is the Postgres connection string the app uses.');
  else if (!/^postgres(ql)?:$/.test(parseUrl(db)?.protocol ?? '')) {
    errors.push('DATABASE_URL must be a Postgres connection string starting with postgresql://.');
  }
  const direct = get('DIRECT_URL');
  // Only migrations use it, and in production they run from GitHub Actions with their own copy.
  if (!direct) {
    if (!production) warnings.push('DIRECT_URL is missing. Database migrations need it (the app itself does not).');
  } else if (!/^postgres(ql)?:$/.test(parseUrl(direct)?.protocol ?? '')) {
    errors.push('DIRECT_URL must be a Postgres connection string starting with postgresql://.');
  }

  // ---- Supabase sign-in ----
  const supabaseUrl = get('SUPABASE_URL');
  if (!supabaseUrl) errors.push('SUPABASE_URL is missing. It is your Supabase project address, e.g. https://abcd.supabase.co.');
  else {
    const u = parseUrl(supabaseUrl);
    const local = u ? LOCAL_HOSTS.has(u.hostname) : false;
    if (!u || !(u.protocol === 'https:' || (local && u.protocol === 'http:'))) {
      errors.push('SUPABASE_URL must be the https:// address of your Supabase project.');
    } else if (u.pathname.replace(/\/+$/, '') !== '' || u.search) {
      errors.push('SUPABASE_URL must be just the project address, with nothing after the domain (no /rest/v1 or /auth/v1).');
    }
  }

  const publishable = get('SUPABASE_PUBLISHABLE_KEY');
  if (!publishable) errors.push('SUPABASE_PUBLISHABLE_KEY is missing. Browsers need it to sign in.');
  else if (looksSecret(publishable)) {
    // This key is sent to every browser, so a secret key here would leak it to the world.
    errors.push(
      'SUPABASE_PUBLISHABLE_KEY holds a SECRET key. It is sent to every browser, so this would expose it. ' +
        'Put the publishable key (sb_publishable_…) here, and rotate the secret key in Supabase.',
    );
  }

  const secret = get('SUPABASE_SECRET_KEY');
  if (!secret) errors.push('SUPABASE_SECRET_KEY is missing. The server needs it to send invitations and password resets.');
  else if (looksPublishable(secret)) {
    errors.push('SUPABASE_SECRET_KEY holds the publishable key. Use the secret key (sb_secret_…) from Supabase.');
  }

  const jwtSecret = get('SUPABASE_JWT_SECRET');
  if (jwtSecret && jwtSecret.length < 32) {
    errors.push('SUPABASE_JWT_SECRET is too short to be a Supabase JWT secret. Leave it unset if your project uses signing keys.');
  }

  // ---- addresses ----
  const appUrl = get('APP_URL');
  if (!appUrl) {
    if (production) errors.push('APP_URL is missing. Links in invitation and password-reset emails point to it.');
  } else {
    const u = parseUrl(appUrl);
    if (!u || !/^https?:$/.test(u.protocol)) errors.push('APP_URL must be a web address starting with https://.');
    else if (production && u.protocol !== 'https:') errors.push('APP_URL must start with https:// in production.');
    else if (production && LOCAL_HOSTS.has(u.hostname)) {
      errors.push('APP_URL points at localhost in production, so email links would not work.');
    }
  }

  const cors = get('CORS_ORIGIN');
  if (!cors) {
    if (production) {
      errors.push('CORS_ORIGIN is missing. List the sites allowed to call this API, e.g. the worker app’s address.');
    }
  } else {
    for (const origin of cors.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (origin === '*') {
        errors.push('CORS_ORIGIN must not be *. List each allowed site instead.');
        continue;
      }
      const u = parseUrl(origin);
      if (!u || !/^https?:$/.test(u.protocol) || u.origin !== origin) {
        errors.push(
          `CORS_ORIGIN has an entry that isn’t a plain site address (${describeOrigin(origin)}). ` +
            'Use the form https://example.com, with no path or trailing slash.',
        );
      }
    }
  }

  // ---- app ----
  const port = get('PORT');
  if (port && !(/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535)) {
    errors.push('PORT must be a whole number between 1 and 65535.');
  }
  const tz = get('SITE_TZ');
  if (tz && !IANAZone.isValidZone(tz)) {
    errors.push('SITE_TZ must be a time zone name such as America/Chicago.');
  }
  const logLevel = get('LOG_LEVEL');
  if (logLevel && !(LOG_LEVELS as readonly string[]).includes(logLevel)) {
    errors.push(`LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}.`);
  }
  const quiet = get('NOTIFY_QUIET');
  if (quiet && quiet !== 'true' && quiet !== 'false') {
    errors.push('NOTIFY_QUIET must be true or false.');
  }

  // ---- Google sign-in (optional) ----
  const google = get('GOOGLE_SIGN_IN');
  if (google && google !== 'true' && google !== 'false') {
    warnings.push('GOOGLE_SIGN_IN must be true or false. "Continue with Google" stays off until it is fixed.');
  }

  // ---- System page (optional) ----
  // Whoever has this email can see every business's accounts. Unset = nobody can.
  const systemAdmin = get('SYSTEM_ADMIN_EMAIL');
  if (systemAdmin && !/^[^\s@,;]+@[^\s@,;]+$/.test(systemAdmin)) {
    warnings.push('SYSTEM_ADMIN_EMAIL must be one email address. The System page stays off until it is fixed.');
  }

  // ---- AI help (optional) ----
  // Without a key, AI help is simply unavailable; the rest of the app is unaffected.
  const anthropic = get('ANTHROPIC_API_KEY');
  if (anthropic && !anthropic.startsWith('sk-ant-')) {
    warnings.push('ANTHROPIC_API_KEY doesn’t look like a Claude API key (they start with sk-ant-). AI help will fail until it is fixed.');
  }
  const aiOff = get('AI_DISABLED');
  if (aiOff && aiOff !== '1' && aiOff !== '0') warnings.push('AI_DISABLED should be 1 (AI off for every business) or unset.');

  // ---- Push alerts (optional) ----
  // Without the key pair, phone and desktop alerts are unavailable; in-app alerts still work.
  const vapidPublic = get('VAPID_PUBLIC_KEY');
  const vapidPrivate = get('VAPID_PRIVATE_KEY');
  if (!!vapidPublic !== !!vapidPrivate) {
    warnings.push('Set both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY, or neither. Push alerts are off until both are set.');
  }
  const vapidSubject = get('VAPID_SUBJECT');
  if (vapidSubject && !/^(mailto:|https:\/\/)/.test(vapidSubject)) {
    warnings.push('VAPID_SUBJECT should start with mailto: or https://. Push alerts may be refused until it is fixed.');
  }

  return { errors, warnings };
}

/** CORS origins aren't secret, but keep messages short and free of anything odd. */
function describeOrigin(origin: string): string {
  return JSON.stringify(origin.length > 60 ? `${origin.slice(0, 57)}...` : origin);
}

/** Print the report; stop the process if anything is wrong. */
export function assertSettings(env: Env = process.env, exit: (code: number) => never = process.exit) {
  const { errors, warnings } = checkSettings(env);
  for (const w of warnings) console.warn(`Setting warning: ${w}`);
  if (errors.length) {
    console.error(
      `The server can’t start: ${errors.length} setting${errors.length === 1 ? ' needs' : 's need'} fixing.\n` +
        errors.map((e) => `  - ${e}`).join('\n') +
        '\nSee docs/environment.md for every setting and where to set it.',
    );
    exit(1);
  }
}
