import { NextResponse } from 'next/server';
import {
  buildSuperAdminCookieOptions,
  createSuperAdminSessionToken,
  getSuperAdminSession,
  isSuperAdminConfigured,
  SUPER_ADMIN_COOKIE_NAME,
  verifySuperAdminCredentials,
} from '@/adapto/super-admin/auth';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';

const LOGIN_RATE_LIMIT = { limit: 5, windowMs: 15 * 60_000 };

function clientIp(request: Request): string {
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return request.headers.get('x-real-ip')?.trim() || 'unknown';
}

export async function GET() {
  const configured = isSuperAdminConfigured();
  const session = configured ? await getSuperAdminSession() : null;
  return NextResponse.json(
    {
      configured,
      authenticated: Boolean(session),
      email: session?.email ?? null,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export async function POST(request: Request) {
  if (!isSuperAdminConfigured()) {
    return NextResponse.json(
      {
        error:
          'Super Admin não configurado nesta instância. Defina SUPER_ADMIN_EMAIL e SUPER_ADMIN_PASSWORD no ambiente.',
      },
      { status: 503 }
    );
  }

  const limit = checkRateLimit(
    `super-admin:login:${clientIp(request)}`,
    LOGIN_RATE_LIMIT
  );
  if (!limit.success) {
    return rateLimitResponse(limit);
  }

  const body = (await request.json().catch(() => null)) as {
    email?: unknown;
    password?: unknown;
  } | null;

  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';

  if (!email || !password || !verifySuperAdminCredentials(email, password)) {
    return NextResponse.json(
      { error: 'E-mail ou senha de Super Admin inválidos.' },
      { status: 401 }
    );
  }

  const token = createSuperAdminSessionToken(email);
  const res = NextResponse.json({
    ok: true,
    email: email.toLowerCase(),
  });
  res.cookies.set({
    ...buildSuperAdminCookieOptions(),
    value: token,
  });
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set({
    name: SUPER_ADMIN_COOKIE_NAME,
    value: '',
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  });
  return res;
}
