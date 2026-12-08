import { parseAstraEvent, processAstraEvent } from './events'
import { gatewayDb, type GatewayBinding } from './server'

export async function processAstraDelivery(binding: GatewayBinding, session: string, id: string) {
  const db = gatewayDb()
  const now = new Date().toISOString()
  const lease = new Date(Date.now() + 60_000).toISOString()
  const { data, error } = await db.from('astracalls_webhook_deliveries').update({ claimed_until: lease })
    .eq('session_id', session).eq('delivery_id', id).is('processed_at', null)
    .or(`claimed_until.is.null,claimed_until.lt.${now}`).select('payload').maybeSingle()
  if (error) throw error
  if (!data) {
    const { data: previous, error: lookupError } = await db.from('astracalls_webhook_deliveries')
      .select('processed_at').eq('session_id', session).eq('delivery_id', id).maybeSingle()
    if (lookupError) throw lookupError
    return Boolean(previous?.processed_at)
  }

  try {
    const event = parseAstraEvent(JSON.stringify(data.payload))
    if (!event || event.data.session !== session) throw new Error('Vínculo do evento incompatível.')
    await processAstraEvent(event, binding, id)
    const { data: finalized, error: finishError } = await db.from('astracalls_webhook_deliveries')
      .update({ payload: null, processed_at: new Date().toISOString(), claimed_until: null })
      .eq('session_id', session).eq('delivery_id', id).eq('claimed_until', lease)
      .select('delivery_id').maybeSingle()
    if (finishError) throw finishError
    if (!finalized) {
      const { data: current, error: currentError } = await db.from('astracalls_webhook_deliveries')
        .select('processed_at').eq('session_id', session).eq('delivery_id', id).maybeSingle()
      if (currentError) throw currentError
      return Boolean(current?.processed_at)
    }
    return true
  } catch (error) {
    await db.from('astracalls_webhook_deliveries').update({ claimed_until: null })
      .eq('session_id', session).eq('delivery_id', id).eq('claimed_until', lease)
    throw error
  }
}
