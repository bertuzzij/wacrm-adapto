-- ============================================================
-- 086_scheduled_message_attachments.sql
--
-- Permite anexar uma ou mais mídias (imagem, documento, vídeo, áudio)
-- como complemento opcional à mensagem de texto agendada, em vez de
-- exigir escolha exclusiva entre texto ou mídia.
--
-- Mantém as colunas legadas (`message_type`, `media_url`, `media_path`,
-- `filename`) sincronizadas para retrocompatibilidade.
--
-- Idempotente — seguro re-executar.
-- ============================================================

ALTER TABLE public.adapto_scheduled_messages
  ADD COLUMN IF NOT EXISTS attachments JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'adapto_scheduled_messages'
      AND con.conname = 'adapto_scheduled_messages_attachments_array_check'
  ) THEN
    ALTER TABLE public.adapto_scheduled_messages
      ADD CONSTRAINT adapto_scheduled_messages_attachments_array_check
      CHECK (jsonb_typeof(attachments) = 'array');
  END IF;
END $$;

-- Backfill idempotente: converte registros antigos com media_url única
-- para o formato do array `attachments` quando ainda estiver vazio.
UPDATE public.adapto_scheduled_messages
SET attachments = jsonb_build_array(
  jsonb_build_object(
    'kind', message_type,
    'media_url', media_url,
    'media_path', media_path,
    'filename', filename
  )
)
WHERE media_url IS NOT NULL
  AND message_type <> 'text'
  AND jsonb_array_length(attachments) = 0;
