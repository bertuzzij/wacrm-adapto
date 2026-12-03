// Reativa o storage de grupos na sessão GOWS e corrige o nome salvo.
//
// ⚠️ Este script FAZ MUDANÇA: liga config.gows.storage.groups e salva.
// Rodar só com confirmação do dono.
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
const headers = { 'X-Api-Key': process.env.WAHA_API_KEY, 'Content-Type': 'application/json' }
const session = process.env.WAHA_SESSION

// 1. Lê a config atual.
const current = await (
  await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
    headers: { 'X-Api-Key': process.env.WAHA_API_KEY },
    signal: AbortSignal.timeout(10_000),
  })
).json()

const gows = current.config?.gows ?? {}
const already = gows.storage?.groups === true

console.log('storage.groups atual:', gows.storage?.groups)

if (already) {
  console.log('já está ligado — nada a fazer.')
  process.exit(0)
}

// 2. PUT da config com groups: true. O WAHA espera { config: { gows: ... } }.
const payload = {
  config: {
    gows: {
      storage: {
        ...gows.storage,
        groups: true,
      },
    },
  },
}

const res = await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
  method: 'PUT',
  headers,
  body: JSON.stringify(payload),
  signal: AbortSignal.timeout(15_000),
})
const body = await res.text()
console.log(`PUT /api/sessions/${session} -> ${res.status}`)
console.log(body.slice(0, 300))

// 3. Confere.
const after = await (
  await fetch(`${base}/api/sessions/${encodeURIComponent(session)}`, {
    headers: { 'X-Api-Key': process.env.WAHA_API_KEY },
    signal: AbortSignal.timeout(10_000),
  })
).json()
console.log('\nstorage.groups agora:', after.config?.gows?.storage?.groups)
console.log('status da sessão:', after.status)
