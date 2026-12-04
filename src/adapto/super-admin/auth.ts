// ============================================================
// Autenticação isolada do Super Admin (server-only).
//
// Por que é isolada do Supabase Auth:
//   - Funciona no dia 1 em deploys novos com banco zerado (basta
//     definir SUPER_ADMIN_EMAIL e SUPER_ADMIN_PASSWORD no .env).
//   - Não polui `profiles` nem a lista de membros da instituição;
//     o owner da instituição nunca vê nem consegue editar o Super Admin.
//   - Falha fechado (fail-closed) quando as variáveis não estão
//     configuradas.
//   - Trocar SUPER_ADMIN_PASSWORD (ou SUPER_ADMIN_SESSION_SECRET)
//     invalida automaticamente todas as sessões anteriores.
// ============================================================

import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

export const SUPER_ADMIN_COOKIE_NAME = 'adapto_super_admin_session';
export const SUPER_ADMIN_SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 horas

export interface SuperAdminSession {
  email: string;
  exp: number;
}

interface EnvConfig {
  email: string;
  password: string | null;
  passwordHash: string | null;
  signingSecret: string;
}

function readConfig(): EnvConfig | null {
  const email = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase() ?? '';
  const password = process.env.SUPER_ADMIN_PASSWORD?.trim() || null;
  const passwordHash = process.env.SUPER_ADMIN_PASSWORD_HASH?.trim() || null;

  if (!email || (!password && !passwordHash)) {
    return null;
  }

  const explicitSecret = process.env.SUPER_ADMIN_SESSION_SECRET?.trim();
  const baseKey =
    process.env.ENCRYPTION_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    'adapto-super-admin-fallback';
  const passwordMaterial = passwordHash ?? password ?? '';

  // Deriva uma chave de assinatura que muda sempre que a senha ou o segredo muda.
  const signingSecret = explicitSecret
    ? crypto
        .createHash('sha256')
        .update(`${explicitSecret}:${passwordMaterial}`)
        .digest('hex')
    : crypto
        .createHash('sha256')
        .update(`${baseKey}:${email}:${passwordMaterial}`)
        .digest('hex');

  return { email, password, passwordHash, signingSecret };
}

export function isSuperAdminConfigured(): boolean {
  return readConfig() !== null;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const aHash = crypto.createHash('sha256').update(a).digest();
  const bHash = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(aHash, bHash);
}

/**
 * Valida hash no formato `scrypt:<saltHex>:<derivedKeyHex>`.
 */
function verifyScryptHash(password: string, encoded: string): boolean {
  const parts = encoded.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, saltHex, hashHex] = parts;
  if (!saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    if (expected.length === 0) return false;
    const derived = crypto.scryptSync(password, saltHex, expected.length);
    return (
      derived.length === expected.length &&
      crypto.timingSafeEqual(derived, expected)
    );
  } catch {
    return false;
  }
}

export function createScryptPasswordHash(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifySuperAdminCredentials(
  email: string,
  password: string
): boolean {
  const cfg = readConfig();
  if (!cfg) return false;

  const normalizedEmail = email.trim().toLowerCase();
  const emailOk = timingSafeEqualString(normalizedEmail, cfg.email);

  let passwordOk = false;
  if (cfg.passwordHash) {
    passwordOk = verifyScryptHash(password, cfg.passwordHash);
  } else if (cfg.password) {
    passwordOk = timingSafeEqualString(password, cfg.password);
  }

  return emailOk && passwordOk;
}

function signPayload(payloadB64: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
}

export function createSuperAdminSessionToken(
  email: string,
  nowMs = Date.now()
): string {
  const cfg = readConfig();
  if (!cfg) {
    throw new Error('Super Admin not configured');
  }
  const exp = Math.floor(nowMs / 1000) + SUPER_ADMIN_SESSION_TTL_SECONDS;
  const payload: SuperAdminSession = {
    email: email.trim().toLowerCase(),
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url'
  );
  const sig = signPayload(payloadB64, cfg.signingSecret);
  return `${payloadB64}.${sig}`;
}

export function verifySuperAdminSessionToken(
  token: string | undefined | null,
  nowMs = Date.now()
): SuperAdminSession | null {
  const cfg = readConfig();
  if (!cfg || !token) return null;

  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;

  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = signPayload(payloadB64, cfg.signingSecret);

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    sigBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(sigBuf, expectedBuf)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as Partial<SuperAdminSession>;

    if (
      typeof parsed.email !== 'string' ||
      typeof parsed.exp !== 'number' ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }

    if (parsed.exp <= Math.floor(nowMs / 1000)) {
      return null;
    }

    if (!timingSafeEqualString(parsed.email.toLowerCase(), cfg.email)) {
      return null;
    }

    return { email: parsed.email.toLowerCase(), exp: parsed.exp };
  } catch {
    return null;
  }
}

export async function getSuperAdminSession(): Promise<SuperAdminSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SUPER_ADMIN_COOKIE_NAME)?.value;
  return verifySuperAdminSessionToken(token);
}

export function buildSuperAdminCookieOptions() {
  return {
    name: SUPER_ADMIN_COOKIE_NAME,
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SUPER_ADMIN_SESSION_TTL_SECONDS,
  };
}

export async function requireSuperAdmin(): Promise<
  | { ok: true; session: SuperAdminSession }
  | { ok: false; response: NextResponse }
> {
  if (!isSuperAdminConfigured()) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error:
            'Super Admin não configurado nesta instância (defina SUPER_ADMIN_EMAIL e SUPER_ADMIN_PASSWORD).',
        },
        { status: 503 }
      ),
    };
  }

  const session = await getSuperAdminSession();
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Não autorizado' }, { status: 401 }),
    };
  }

  return { ok: true, session };
}
