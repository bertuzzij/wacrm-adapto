-- ============================================================
-- 101_message_transcripts.sql
--
-- Persiste a transcrição dos áudios recebidos e enviados.
--
-- Por que a coluna existe: até aqui a transcrição era só de tela. O
-- botão "Transcrever" na bolha chamava a Groq e devolvia o texto na
-- resposta da requisição — nada era gravado. Para a IA, um áudio era
-- apenas `[Áudio]`: o Copilot, o Resumo, o rascunho e o auto-reply não
-- tinham como saber o que o cliente falou.
--
-- Com o texto na linha, todo mundo lê a mesma transcrição: a bolha
-- mostra sem novo gasto, e as ferramentas de análise recebem o conteúdo
-- real. `transcript` é o texto consolidado; `transcribed_at` guarda
-- quando foi gerado, para auditoria e para não retranscrever à toa.
--
-- A transcrição é dado do cliente — herda a RLS de `messages`
-- (messages_select / messages_modify, migration 017), sem policy nova.
--
-- Idempotente — safe to re-run.
-- ============================================================

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS transcript TEXT,
  ADD COLUMN IF NOT EXISTS transcribed_at TIMESTAMPTZ;

COMMENT ON COLUMN public.messages.transcript IS
  'Transcrição do áudio (Groq/Whisper). Preenchida na ingestão ou sob demanda; lida pela IA e pela bolha.';

COMMENT ON COLUMN public.messages.transcribed_at IS
  'Quando a transcrição foi gerada. NULL quando ainda não transcrito.';
