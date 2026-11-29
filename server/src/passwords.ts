import { randomInt } from 'node:crypto';

export const MIN_PASSWORD_LENGTH = 10;

// Passwords that must never be chosen (the demo password and the usual suspects).
const BLOCKED = new Set([
  'password123',
  'password1234',
  'password12345',
  'passw0rd123',
  '1234567890',
  '0123456789',
  'qwertyuiop',
  'iloveyou123',
  'letmein123',
  'changeme123',
  'welcome123',
  'supervisor',
]);

/** Returns a reason the password is not allowed, or null if it's fine. */
export function passwordProblem(password: string, email?: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password.length > 200) return 'Use at most 200 characters';
  const lower = password.toLowerCase();
  if (BLOCKED.has(lower)) return 'That password is too common';
  if (/^(.)\1+$/.test(password)) return 'Don’t repeat a single character';
  const local = email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 3 && lower.includes(local)) return 'Don’t include your email name in the password';
  return null;
}

// No 0/O/1/l/I, so a temporary password is easy to read out loud or copy by hand.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** A temporary password like "k7mq-3xtr-p9wd" (cryptographically random, ~70 bits). */
export function temporaryPassword(): string {
  const group = () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return [group(), group(), group()].join('-');
}
