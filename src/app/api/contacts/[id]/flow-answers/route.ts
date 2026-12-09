import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { requireModule } from '@/adapto/entitlements/server'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * GET /api/contacts/[id]/flow-answers
 *
 * Every variable a flow captured for this contact, newest run first,
 * with the flow's name attached.
 *
 * Why a read model instead of querying `flow_runs` from the browser:
 * the answer for a contact is spread across N runs, each carrying a
 * different `vars` shape (the keys come from whatever `collect_input`
 * nodes that flow happened to use). Flattening and deduplicating that
 * belongs on the server, where the runs are already fetched per contact
 * and the browser isn't asked to join three tables.
 *
 * The values themselves are customer-supplied text, so they must not be
 * written into logs; this route only reads.
 *
 * RLS scopes both tables to the caller's account; the explicit
 * `account_id` filter is defence in depth for the service-role-free
 * path (this uses the caller's client).
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params

  let accountId: string
  try {
    const ctx = await getCurrentAccount()
    await requireModule(ctx.accountId, 'flows')
    accountId = ctx.accountId
  } catch (err) {
    return toErrorResponse(err)
  }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: t('common.unauthorized') }, { status: 401 })
  }

  // Ownership first — a contact from another account must 404 rather
  // than return an empty answer list, which would leak its existence.
  const { data: contact } = await supabase
    .from('contacts')
    .select('id')
    .eq('id', id)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!contact) {
    return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
  }

  const { data: runs, error } = await supabase
    .from('flow_runs')
    .select('id, flow_id, status, started_at, vars, flow:flows(id, name)')
    .eq('account_id', accountId)
    .eq('contact_id', id)
    .order('started_at', { ascending: false })
    .limit(50)
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  type RunRow = {
    id: string
    flow_id: string
    status: string
    started_at: string
    vars: Record<string, unknown> | null
    flow: { id: string; name: string } | null
  }

  // Only runs that actually captured something — an empty `vars` object
  // is the common case (a package of sends with no collect_input) and
  // would pad the list with rows that say nothing.
  const answers = ((runs ?? []) as unknown as RunRow[])
    .filter((run) => run.vars && Object.keys(run.vars).length > 0)
    .map((run) => ({
      run_id: run.id,
      flow_id: run.flow_id,
      flow_name: run.flow?.name ?? null,
      status: run.status,
      started_at: run.started_at,
      answers: Object.entries(run.vars ?? {}).map(([key, value]) => ({
        key,
        // Values are arbitrary JSON — strings in practice, but a
        // future node could store a number. Render as text so the
        // client never has to narrow.
        value:
          value === null || value === undefined
            ? ''
            : typeof value === 'string'
              ? value
              : JSON.stringify(value),
      })),
    }))

  return NextResponse.json({ answers })
}
