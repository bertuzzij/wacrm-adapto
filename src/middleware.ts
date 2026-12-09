import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { isPublicSignupAllowedServer } from '@/adapto/super-admin/signup-policy'

/**
 * Webhook routes that authenticate themselves and must bypass the
 * session cookie check below.
 *
 *   /api/whatsapp/webhook       — Meta Cloud API; verifies x-hub-signature-256
 *                                 against META_APP_SECRET.
 *   /api/whatsapp/waha-webhook  — WAHA; verifies ?token / x-webhook-token
 *                                 against WAHA_WEBHOOK_SECRET.
 *
 * Precise matching (exact or prefix + '/') rather than `includes()`, so a
 * future route with "webhook" anywhere in its name can't inherit the
 * exemption by accident.
 */
const PUBLIC_WEBHOOK_PATHS = [
  '/api/whatsapp/webhook',
  '/api/whatsapp/waha-webhook',
  '/api/whatsapp/astracalls-webhook',
] as const

function isPublicWebhookPath(pathname: string): boolean {
  return PUBLIC_WEBHOOK_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`)
  )
}

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges — the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie)
    })
    return response
  }

  // Auth pages - redirect to dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click. Without this,
  // a forwarded invite link to someone who's already signed in
  // would silently drop them on /dashboard.
  if (user && (
    request.nextUrl.pathname === '/login' ||
    request.nextUrl.pathname === '/signup' ||
    request.nextUrl.pathname === '/forgot-password'
  )) {
    const url = request.nextUrl.clone()
    const inviteToken = request.nextUrl.searchParams.get('invite')
    if (
      inviteToken &&
      (request.nextUrl.pathname === '/login' ||
        request.nextUrl.pathname === '/signup')
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`
      url.search = ''
    } else {
      url.pathname = '/dashboard'
      url.search = ''
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Bloqueio do cadastro público (/signup): novas instituições nascem apenas
  // pelo Super Admin (/super-admin), salvo se ALLOW_PUBLIC_SIGNUP=true.
  if (
    !user &&
    request.nextUrl.pathname === '/signup' &&
    !isPublicSignupAllowedServer()
  ) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.search = ''
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Protected pages - redirect to login if not authenticated
  // Every top-level route under src/app/(dashboard)/ belongs here —
  // middleware.test.ts reads that directory and fails on a missing one.
  const protectedPaths = ['/dashboard', '/inbox', '/instagram', '/contacts', '/tasks', '/agenda', '/calls', '/pipelines', '/reports', '/broadcasts', '/automations', '/flows', '/agents', '/notifications', '/errors', '/settings']
  if (!user && protectedPaths.some(path => request.nextUrl.pathname.startsWith(path))) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // API routes that need auth (not webhooks)
  //
  // The webhook exemption used to be a substring check for '/webhook',
  // which silently missed '/api/whatsapp/waha-webhook' (the substring
  // '/webhook' does not occur in '/waha-webhook'). WAHA mode therefore
  // answered 401 to every event — before the route's own token check
  // ever ran. Listing the paths explicitly keeps this honest: a new
  // webhook route that self-authenticates has to be added here, and the
  // tests in middleware.test.ts fail until it is.
  if (!user && request.nextUrl.pathname.startsWith('/api/whatsapp/') &&
      !isPublicWebhookPath(request.nextUrl.pathname)) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    )
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|push/onesignal/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
