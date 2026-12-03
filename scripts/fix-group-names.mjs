// Corrige os nomes de grupo salvos com o fallback '(grupo sem nome)'.
//
// O fluxo normal: o webhook sobrescreve o nome do contato a cada mensagem
// de grupo com o valor do WAHA. Mas o contato só é atualizado quando chega
// mensagem — então o nome errado fica até a próxima mensagem do grupo.
// Este script consulta o WAHA agora e corrige direto, sem esperar.
import { readFileSync, existsSync } from 'node:fs'
import { createClient } from '@supabase/supabase-js'

function loadEnv() {
  for (const file of ['.env.local', '.env']) {
    if (!existsSync(file)) continue
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
      }
    }
  }
}
loadEnv()

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
)
const base = process.env.WAHA_URL
const headers = { 'X-Api-Key': process.env.WAHA_API_KEY }
const session = process.env.WAHA_SESSION

const { data: groups, error } = await supabase
  .from('contacts')
  .select('id, phone, name')
  .like('phone', 'group:%')

if (error) {
  console.error('erro:', error.message)
  process.exit(1)
}

for (const g of groups ?? []) {
  const jid = (g.phone ?? '').replace('group:', '')

  // Regra de segurança do fork: nome manual é intocável. Como não há
  // `name_source` visível aqui, só corrijo quando o nome atual é o
  // fallback — os bons ficam como estão.
  const isFallback = !g.name || g.name === '(grupo sem nome)'
  if (!isFallback) {
    console.log(`ok: ${g.name}`)
    continue
  }

  try {
    const r = await fetch(
      `${base}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(jid)}`,
      { headers, signal: AbortSignal.timeout(10_000) },
    )
    if (!r.ok) {
      console.log(`falha (${r.status}) para ${jid}`)
      continue
    }
    const data = await r.json()
    const name = (data?.Name ?? '').trim()
    if (!name) {
      console.log(`WAHA sem nome para ${jid}`)
      continue
    }

    const { error: updError } = await supabase
      .from('contacts')
      .update({ name })
      .eq('id', g.id)

    console.log(`${updError ? 'ERRO: ' + updError.message : 'corrigido'}: ${name}`)
  } catch (e) {
    console.log(`erro ${jid}: ${String(e).slice(0, 50)}`)
  }
}
process.exit(0)
