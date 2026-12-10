// Preenche `messages.transcript` para áudios que ainda não têm texto.
//
// Por que existe: a transcrição passou a ser persistida na migration 101,
// mas os áudios anteriores ficaram sem. Sem isto, uma conversa antiga
// continua `[Áudio sem transcrição]` até o atendente abrir e clicar em
// "Transcrever" (ou a IA montar o contexto e gastar o orçamento da
// análise). Rodar uma vez preenche o histórico; a ingestão cuida do resto.
//
//   node scripts/backfill-transcripts.mjs --dry-run   # lista o que faria
//   node scripts/backfill-transcripts.mjs --limit 20  # lote controlado
//   node scripts/backfill-transcripts.mjs             # tudo (sequencial)
//
// É idempotente: só toca linhas com `transcript IS NULL`. Falha de uma
// mensagem (áudio corrompido, Groq fora) não interrompe o lote — ela fica
// de fora e uma próxima execução tenta de novo.
//
// Sequencial de propósito: a Groq limita requisições por minuto, e um
// backfill em paralelo estouraria a cota da conta inteira.

import { createClient } from '@supabase/supabase-js';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');

/** Lê uma variável do ambiente ou de .env.local (git-ignored). */
function env(name) {
  if (process.env[name]) return process.env[name];
  for (const file of ['.env.local', '.env']) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    const line = readFileSync(path, 'utf8')
      .split(/\r?\n/)
      .find((l) => l.trim().startsWith(`${name}=`));
    if (line)
      return line
        .slice(line.indexOf('=') + 1)
        .trim()
        .replace(/^['"]|['"]$/g, '');
  }
  return null;
}

const url = env('NEXT_PUBLIC_SUPABASE_URL');
const key = env('SUPABASE_SERVICE_ROLE_KEY');
if (!url || !key) {
  console.error(
    'Faltam NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (.env.local).'
  );
  process.exit(1);
}

// `transcribeMessageAudio` monta o próprio client, decripta a chave do
// provedor e resolve mídia do WAHA/Astra pelo gateway. Tudo isso lê o
// ambiente do PROCESSO, não só o client criado abaixo — sem WAHA_URL, o
// caminho de download devolve URL relativa e o fetch falha.
process.env.NEXT_PUBLIC_SUPABASE_URL = url;
process.env.SUPABASE_SERVICE_ROLE_KEY = key;
for (const name of [
  'ENCRYPTION_KEY',
  'WAHA_URL',
  'WAHA_API_KEY',
  'WAHA_SESSION',
  'ASTRACALLS_URL',
  'ASTRACALLS_API_KEY',
]) {
  const value = env(name);
  if (value) process.env[name] = value;
}
process.env.ENCRYPTION_KEY ||= env('ENCRYPTION_KEY') ?? '';

const limitArg = process.argv.indexOf('--limit');
const maxRows = limitArg !== -1 ? Number(process.argv[limitArg + 1]) : Infinity;

// A transcrição é importada do código real (não reimplementada aqui) para
// usar exatamente o mesmo caminho de download e o mesmo prompt da app.
const { transcribeMessageAudio } =
  await import('../src/lib/ai/transcribe-audio.ts');

const db = createClient(url, key, { auth: { persistSession: false } });

console.log(
  dryRun ? 'Modo dry-run — nada será gravado.\n' : 'Backfill de transcrições\n'
);

const { data: rows, error } = await db
  .from('messages')
  .select('id, media_url, media_type, conversations!inner(account_id)')
  .eq('content_type', 'audio')
  .is('transcript', null)
  .not('media_url', 'is', null)
  .order('created_at', { ascending: true });

if (error) {
  console.error('Falha ao listar áudios:', error.message);
  process.exit(1);
}

const pending = (rows ?? []).filter((r) => r.conversations?.account_id);
console.log(`${pending.length} áudio(s) sem transcrição.`);

if (dryRun || pending.length === 0) {
  for (const r of pending.slice(0, 10)) {
    console.log(`  · ${r.id}  ${(r.media_url ?? '').slice(0, 60)}`);
  }
  if (pending.length > 10) console.log(`  … e mais ${pending.length - 10}`);
  process.exit(0);
}

let ok = 0;
let failed = 0;
const startedAt = Date.now();

for (const [index, row] of pending.slice(0, maxRows).entries()) {
  const prefix = `[${index + 1}/${Math.min(pending.length, maxRows)}] ${row.id}`;

  try {
    // 429 é cota, não defeito do áudio: espera e tenta de novo. Sem
    // isto, uma rajada herdada de outra execução marca o lote inteiro
    // como falha e o áudio fica sem transcrição até a próxima rodada.
    let result;
    for (let attempt = 0; ; attempt += 1) {
      try {
        result = await transcribeMessageAudio(
          row.conversations.account_id,
          row.media_url,
          row.media_type ?? null
        );
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const rateLimited = message.includes('429');
        if (!rateLimited || attempt >= 3) throw err;
        const waitMs = 20_000 * (attempt + 1);
        console.warn(`${prefix} — cota da Groq, aguardando ${waitMs / 1000}s`);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }

    const text = result.text.trim();
    if (!text) {
      failed += 1;
      console.warn(`${prefix} — transcrição vazia`);
      continue;
    }

    const { error: updateError } = await db
      .from('messages')
      .update({ transcript: text, transcribed_at: new Date().toISOString() })
      .eq('id', row.id);

    if (updateError) {
      failed += 1;
      console.warn(`${prefix} — falha ao gravar: ${updateError.message}`);
      continue;
    }

    ok += 1;
    console.log(`${prefix} — ok (${result.durationMs}ms) ${text.slice(0, 60)}`);
  } catch (err) {
    failed += 1;
    console.warn(`${prefix} — ${err instanceof Error ? err.message : err}`);
  }

  // Respiro entre chamadas: a Groq limita o Whisper a 20 req/min por
  // organização e o backfill não é urgente. 3,2s mantém ~18/min, abaixo
  // da cota — 400ms estourava e as linhas voltavam com 429.
  await new Promise((resolve) => setTimeout(resolve, 3200));
}

const seconds = Math.round((Date.now() - startedAt) / 1000);
console.log(
  `\nConcluído: ${ok} gravada(s), ${failed} falha(s) em ${seconds}s.`
);
process.exit(failed > 0 ? 1 : 0);
