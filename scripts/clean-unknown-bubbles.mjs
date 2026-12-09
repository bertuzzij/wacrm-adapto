// Remove da timeline as bolhas "[WhatsApp: unknown]" gravadas antes do
// filtro de ruído de protocolo (src/adapto/whatsapp-gateways/message-classify.ts).
//
// Uso:
//   node scripts/clean-unknown-bubbles.mjs            # só conta (dry-run)
//   node scripts/clean-unknown-bubbles.mjs --apply    # apaga
//
// A string existe porque o AstraCalls entrega mensagens de protocolo do
// WhatsApp (HISTORY_SYNC_NOTIFICATION, senderKeyDistribution, pinInChat…)
// com type "unknown"; elas não têm remetente humano nem conteúdo.

import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const apply = process.argv.includes('--apply')
const PLACEHOLDER = '[WhatsApp: unknown]'

function readDbUrl() {
  if (process.env.SUPABASE_DB_URL) return process.env.SUPABASE_DB_URL
  for (const name of ['.env.migrate', '.env.local']) {
    const file = join(root, name)
    if (!existsSync(file)) continue
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*SUPABASE_DB_URL\s*=\s*(.*?)\s*$/)
      if (m) return m[1].replace(/^['"]|['"]$/g, '')
    }
  }
  return null
}

const url = readDbUrl()
if (!url) {
  console.error('SUPABASE_DB_URL não encontrado (.env.local ou .env.migrate).')
  process.exit(1)
}

// O host direto (db.<ref>.supabase.co) costuma resolver apenas para IPv6, que
// não tem rota em muitas redes locais — a conexão fica pendurada em vez de
// falhar. O pooler em IPv4 evita isso. Host e região vêm do ambiente para o
// arquivo não carregar dados desta instalação.
//
//   SUPABASE_POOLER_HOST=aws-0-<região>.pooler.supabase.com
const poolerHost = process.env.SUPABASE_POOLER_HOST?.trim()
const pass = url.match(/:\/\/[^:]+:([^@]+)@/)?.[1]
const ref = url.match(/:\/\/(?:[^:@]+)\.([^.:]+)[.:/]/)?.[1]

let connectionString = url
if (poolerHost) {
  if (!pass || !ref) {
    console.error('SUPABASE_DB_URL precisa incluir usuário e senha para usar o pooler.')
    process.exit(1)
  }
  const user = `postgres.${ref}`
  const password = encodeURIComponent(decodeURIComponent(pass))
  connectionString =
    `${url.split('://')[0]}://${user}:${password}@${poolerHost}:5432/postgres`
}

const client = new pg.Client({
  connectionString,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15_000,
  statement_timeout: 120_000,
})

await client.connect()

const { rows: tally } = await client.query(
  `SELECT count(*)::int AS total,
          count(*) FILTER (WHERE sender_type = 'contact')::int AS inbound,
          min(created_at) AS primeiro,
          max(created_at) AS ultimo
     FROM messages
    WHERE content_text = $1`,
  [PLACEHOLDER],
)
console.log('bolhas encontradas:', JSON.stringify(tally[0]))

if (!tally[0].total) {
  await client.end()
  process.exit(0)
}

const { rows: sample } = await client.query(
  `SELECT id, conversation_id, sender_type, created_at
     FROM messages WHERE content_text = $1
    ORDER BY created_at DESC LIMIT 5`,
  [PLACEHOLDER],
)
console.log('amostra:', JSON.stringify(sample, null, 1))

if (!apply) {
  console.log('\n(dry-run) nada foi apagado. Rode com --apply para remover.')
  await client.end()
  process.exit(0)
}

await client.query('BEGIN')
try {
  // `last_message_text` da conversa pode apontar para a bolha removida —
  // recalcula para a mensagem anterior, senão a lista mostra texto fantasma.
  const { rowCount } = await client.query(
    `DELETE FROM messages WHERE content_text = $1`,
    [PLACEHOLDER],
  )
  console.log('mensagens removidas:', rowCount)

  await client.query(
    `UPDATE conversations c
        SET last_message_text = sub.content_text
       FROM (
         SELECT DISTINCT ON (m.conversation_id)
                m.conversation_id, m.content_text
           FROM messages m
          ORDER BY m.conversation_id, m.created_at DESC
       ) sub
      WHERE c.id = sub.conversation_id
        AND c.last_message_text = $1`,
    [PLACEHOLDER],
  )

  await client.query('COMMIT')
  console.log('commit ok')
} catch (err) {
  await client.query('ROLLBACK')
  console.error('rollback:', err.message)
  process.exitCode = 1
} finally {
  await client.end()
}
