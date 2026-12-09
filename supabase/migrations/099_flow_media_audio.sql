-- ============================================================
-- 099_flow_media_audio.sql
--
-- Widens the `flow-media` bucket to accept audio files, so a
-- `send_media` node can deliver a voice note as part of a content
-- package an agent fires from the inbox.
--
-- Why the bucket needed changing at all: the node type already
-- accepted an `audio` kind at the WhatsApp layer (`MediaKind` in
-- `lib/whatsapp/meta-api.ts` has carried it since before Flows), and
-- the gateway senders all handle it — WAHA posts to `/api/sendVoice`,
-- Meta sends `{ link }` only and lets WhatsApp render the OGG/Opus as
-- a playable waveform. Only the storage policy refused the upload.
--
-- The MIME list is copied verbatim from migration 023's `chat-media`
-- bucket, which already accepts exactly the set the inbox recorder
-- produces (`audio/ogg`) plus the formats Meta accepts when uploaded
-- from elsewhere. Keeping the two lists identical means "a file the
-- composer can send is a file a flow can send".
--
-- Size limit is untouched (16 MB, migration 016) — it already covers
-- Meta's audio cap.
--
-- Idempotent — safe to re-run. Mirrors 016's UPSERT shape.
-- ============================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'flow-media',
  'flow-media',
  TRUE,
  16777216, -- 16 MB (Meta video cap; documents/images/audio fit under this)
  ARRAY[
    -- Images
    'image/png', 'image/jpeg', 'image/webp',
    -- Videos
    'video/mp4', 'video/3gpp',
    -- Documents
    'application/pdf',
    'application/vnd.ms-powerpoint',
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'text/plain',
    -- Áudio (notas de voz) — mesmo conjunto que o bucket chat-media
    -- já aceita desde a 023. `audio/ogg` é o que o gravador da inbox
    -- produz; os demais cobrem arquivo enviado de fora.
    'audio/ogg',
    'audio/mpeg',
    'audio/aac',
    'audio/mp4',
    'audio/amr'
  ]
)
ON CONFLICT (id) DO UPDATE
SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;
