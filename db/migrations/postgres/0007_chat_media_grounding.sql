-- Additive migration 0007: Multimodal attachments, web sources, and generated/related media on chat_messages
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachments_json TEXT;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS sources_json TEXT;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS media_json TEXT;
