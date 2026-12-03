// Aguarda a sessão voltar a WORKING e verifica os grupos.
import { readFileSync, existsSync } from 'node:fs'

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

const base = process.env.WAHA_URL
const headers = { 'X-Api-Key': process.env.WAHA_API_KEY }
const session = process.env.WAHA_SESSION

let working = false
for (let i = 0; i < 20; i++) {
  const s = await (
    await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    })
  ).json()
  if (s.status === 'WORKING') {
    console.log(`sessão WORKING após ${i * 5}s`)
    working = true
    break
  }
  console.log(`aguardando... ${s.status}`)
  await new Promise((r) => setTimeout(r, 5000))
}
if (!working) {
  console.log('sessão não voltou a WORKING em 100s')
  process.exit(1)
}

// Testa os grupos de novo.
const groups = [
  '5511971415149-1593719147@g.us',
  '5516997222644-1612366296@g.us',
  '120363428761761505@g.us',
]

for (const jid of groups) {
  try {
    const r = await fetch(
      `${base}/api/${encodeURIComponent(session)}/groups/${encodeURIComponent(jid)}`,
      { headers, signal: AbortSignal.timeout(10_000) },
    )
    if (!r.ok) {
      console.log(`${jid} -> ${r.status}`)
      continue
    }
    const data = await r.json()
    console.log(`${jid}`)
    console.log(`  Name  : ${data?.Name ?? '(null)'}`)
    console.log(`  Picture: ${data?.Picture ?? '(não informado)'}`)
    console.log(`  participantes: ${data?.Participants?.length ?? 0}`)
  } catch (e) {
    console.log(`${jid} -> ERRO ${String(e).slice(0, 40)}`)
  }
}
process.exit(0)
