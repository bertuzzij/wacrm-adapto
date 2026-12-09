import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { requireModule } from '@/adapto/entitlements/server'
import { startManualFlowRun } from '@/lib/flows/engine'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/flows/[id]/run
 *
 * Body: { conversation_id: string }
 *
 * Fires a flow on demand from the inbox — the "content package" case:
 * an agent has just replied to a lead and now wants the flow to walk
 * them through a scripted sequence of text, voice note and video,
 * instead of attaching each file by hand.
 *
 * The contact is derived from the conversation rather than taken from
 * the body: the conversation the agent has open is the ground truth
 * for who receives the messages, and `conversations.contact_id` is
 * NOT NULL. A caller-supplied contact id would add a second input that
 * could disagree with the conversation the agent is actually looking
 * at. The engine still re-verifies that both rows belong to the
 * account before a single send goes out.
 *
 * Firing sends outbound WhatsApp, so it requires `agent` (a viewer
 * must not be able to make the bot talk) and the `flows` module.
 * Responses:
 *   200 { outcome, flow_run_id? }
 *   400 missing conversation_id
 *   404 flow not found / not active / not runnable / conversation gone
 *   409 the contact already has an active run
 *   500 the runner hit an unrecoverable error
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params

  let accountId: string
  let userId: string
  try {
    const ctx = await requireRole('agent')
    await requireModule(ctx.accountId, 'flows')
    accountId = ctx.accountId
    userId = ctx.userId
  } catch (err) {
    return toErrorResponse(err)
  }

  const limit = checkRateLimit(`flow-run:${userId}`, RATE_LIMITS.flowRun)
  if (!limit.success) return rateLimitResponse(limit)

  const body = (await request.json().catch(() => null)) as
    | { conversation_id?: string }
    | null
  const conversationId = body?.conversation_id
  if (!conversationId) {
    return NextResponse.json(
      { error: t('flows.runNeedsTarget') },
      { status: 400 },
    )
  }

  // Ownership of the flow itself. The engine re-checks with the
  // service-role client (it needs the full row anyway), but doing it
  // here with the caller's RLS-scoped client first keeps the 404
  // identical to every other /api/flows route for a flow that exists
  // in another account.
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: t('common.unauthorized') }, { status: 401 })
  }
  // Flow and conversation in one round trip. RLS scopes both to the
  // caller's account — a flow or conversation from another tenant
  // simply comes back empty.
  const [flowRes, convRes] = await Promise.all([
    supabase
      .from('flows')
      .select('id, status, trigger_type, entry_node_id')
      .eq('id', id)
      .maybeSingle(),
    supabase
      .from('conversations')
      .select('id, contact_id')
      .eq('id', conversationId)
      .maybeSingle(),
  ])
  const flow = flowRes.data
  const conversation = convRes.data as { id: string; contact_id: string } | null
  if (!flow) {
    return NextResponse.json({ error: t('common.notFound') }, { status: 404 })
  }
  if (
    flow.status !== 'active' ||
    flow.trigger_type === 'first_inbound_message' ||
    !flow.entry_node_id
  ) {
    return NextResponse.json(
      { error: t('flows.notRunnable') },
      { status: 404 },
    )
  }
  if (!conversation) {
    return NextResponse.json(
      { error: t('common.conversationNotFound') },
      { status: 404 },
    )
  }

  const result = await startManualFlowRun({
    flowId: id,
    accountId,
    userId,
    contactId: conversation.contact_id,
    conversationId,
  })

  switch (result.outcome) {
    case 'started':
    case 'completed':
    case 'handed_off':
      return NextResponse.json({
        outcome: result.outcome,
        flow_run_id: result.flow_run_id,
      })
    case 'run_in_progress':
      return NextResponse.json(
        { error: t('flows.runInProgress') },
        { status: 409 },
      )
    case 'not_runnable':
      return NextResponse.json(
        { error: t('flows.notRunnable') },
        { status: 404 },
      )
    case 'run_error':
    default:
      return NextResponse.json(
        { error: t('flows.runFailed') },
        { status: 500 },
      )
  }
}
