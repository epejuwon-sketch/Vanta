-- VANTA: Add persisted JARVIS tool execution trace column to chat_messages
-- Additive and idempotent.

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS tool_steps_json TEXT;
