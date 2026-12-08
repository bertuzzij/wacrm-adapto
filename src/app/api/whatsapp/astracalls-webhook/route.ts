import { readCappedBody } from '@/lib/whatsapp/webhook-body'
import { parseAstraEvent } from '@/adapto/whatsapp-gateways/events'
import { astraDeliveryId } from '@/adapto/whatsapp-gateways/signature'
import { processAstraDelivery } from '@/adapto/whatsapp-gateways/deliveries'
import { gatewayDb, getGatewayBinding } from '@/adapto/whatsapp-gateways/server'

export const maxDuration = 60

export async function POST(request: Request) {
  const raw = await readCappedBody(request)
  if (raw === null) return Response.json({ error: 'Payload muito grande.' }, { status: 413 })
  const event = parseAstraEvent(raw)
  if (!event) return Response.json({ error: 'Envelope inválido.' }, { status: 400 })
  const session = event.data.session
  const id = astraDeliveryId(raw, request.headers, session)
  if (!id) return Response.json({ error: 'Assinatura inválida.' }, { status: 401 })

  try {
    const binding = await getGatewayBinding('astra_session_id', session)
    if (!binding) return Response.json({ error: 'Sessão desconhecida.' }, { status: 404 })
    if (event.type === 'test') return Response.json({ status: 'verified' })
    if (binding.active_gateway !== 'astracalls' && event.type !== 'recording') {
      return Response.json({ status: 'inactive' })
    }
    const { error } = await gatewayDb().from('astracalls_webhook_deliveries').upsert({
      session_id: session, delivery_id: id, payload: event,
    }, { onConflict: 'session_id,delivery_id', ignoreDuplicates: true })
    if (error) throw error
    if (!await processAstraDelivery(binding, session, id)) return new Response(null, { status: 503 })
    return Response.json({ status: 'processed' })
  } catch {
    console.warn('[astracalls-webhook] falha ao receber ou processar entrega assinada.')
    return new Response(null, { status: 503 })
  }
}
