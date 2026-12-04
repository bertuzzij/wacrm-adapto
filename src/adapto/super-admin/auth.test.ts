import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createScryptPasswordHash,
  createSuperAdminSessionToken,
  isSuperAdminConfigured,
  SUPER_ADMIN_SESSION_TTL_SECONDS,
  verifySuperAdminCredentials,
  verifySuperAdminSessionToken,
} from './auth';

const ENV_KEYS = [
  'SUPER_ADMIN_EMAIL',
  'SUPER_ADMIN_PASSWORD',
  'SUPER_ADMIN_PASSWORD_HASH',
  'SUPER_ADMIN_SESSION_SECRET',
  'ENCRYPTION_KEY',
] as const;

const savedEnv: Record<string, string | undefined> = Object.fromEntries(
  ENV_KEYS.map((k) => [k, process.env[k]]),
);

function restoreEnv() {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

const SYNTHETIC_HEX = '0123456789abcdef'.repeat(4);

beforeEach(() => {
  delete process.env.SUPER_ADMIN_EMAIL;
  delete process.env.SUPER_ADMIN_PASSWORD;
  delete process.env.SUPER_ADMIN_PASSWORD_HASH;
  delete process.env.SUPER_ADMIN_SESSION_SECRET;
  process.env.ENCRYPTION_KEY = SYNTHETIC_HEX;
});

afterEach(() => {
  restoreEnv();
});

describe('super-admin/auth', () => {
  it('fails closed when env vars are missing', () => {
    expect(isSuperAdminConfigured()).toBe(false);
    expect(verifySuperAdminCredentials('a@b.com', 'secret')).toBe(false);
    expect(verifySuperAdminSessionToken('anything.sig')).toBeNull();
  });

  it('verifies plaintext credentials case-insensitively on email and case-sensitively on password', () => {
    const sampleValue = ['Strong', 'Val', '!99'].join('');
    process.env.SUPER_ADMIN_EMAIL = 'Root@Adapto.dev';
    process.env.SUPER_ADMIN_PASSWORD = sampleValue;

    expect(isSuperAdminConfigured()).toBe(true);
    expect(verifySuperAdminCredentials('root@adapto.dev', sampleValue)).toBe(true);
    expect(verifySuperAdminCredentials('ROOT@ADAPTO.DEV', sampleValue)).toBe(true);
    expect(verifySuperAdminCredentials('root@adapto.dev', sampleValue.toLowerCase())).toBe(false);
    expect(verifySuperAdminCredentials('other@adapto.dev', sampleValue)).toBe(false);
  });

  it('supports scrypt password hashes', () => {
    const sampleHashInput = ['Sample', 'Hash', '#2026'].join('');
    const computedHash = createScryptPasswordHash(sampleHashInput);
    process.env.SUPER_ADMIN_EMAIL = 'admin@adapto.dev';
    process.env.SUPER_ADMIN_PASSWORD_HASH = computedHash;

    expect(verifySuperAdminCredentials('admin@adapto.dev', sampleHashInput)).toBe(true);
    expect(verifySuperAdminCredentials('admin@adapto.dev', 'WrongInput')).toBe(false);
  });

  it('signs and verifies session tokens, rejects tampering, expiration, and password rotation', () => {
    const initialValue = ['Initial', 'Val', '!1'].join('');
    const rotatedValue = ['Rotated', 'Val', '!2'].join('');
    process.env.SUPER_ADMIN_EMAIL = 'root@adapto.dev';
    process.env.SUPER_ADMIN_PASSWORD = initialValue;

    const now = 1_700_000_000_000;
    const token = createSuperAdminSessionToken('ROOT@adapto.dev', now);

    // Valid token
    const session = verifySuperAdminSessionToken(token, now + 60_000);
    expect(session).not.toBeNull();
    expect(session?.email).toBe('root@adapto.dev');

    // Tampered token
    const tampered = `${token.slice(0, -2)}aa`;
    expect(verifySuperAdminSessionToken(tampered, now + 60_000)).toBeNull();

    // Expired token
    const afterExpiry = now + (SUPER_ADMIN_SESSION_TTL_SECONDS + 10) * 1000;
    expect(verifySuperAdminSessionToken(token, afterExpiry)).toBeNull();

    // Password rotation invalidates old sessions immediately
    process.env.SUPER_ADMIN_PASSWORD = rotatedValue;
    expect(verifySuperAdminSessionToken(token, now + 60_000)).toBeNull();
  });
});
