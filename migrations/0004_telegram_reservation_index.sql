ALTER TABLE reservations ADD COLUMN telegram_status TEXT NOT NULL DEFAULT 'pending'
  CHECK(telegram_status IN ('pending','paid','rejected','expired','released'));
ALTER TABLE reservations ADD COLUMN telegram_chat_id TEXT;
ALTER TABLE reservations ADD COLUMN telegram_message_id INTEGER;
ALTER TABLE reservations ADD COLUMN telegram_sync_pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reservations ADD COLUMN idempotency_key TEXT;

UPDATE reservations SET telegram_status=status;
CREATE UNIQUE INDEX reservations_idempotency_key ON reservations(idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX reservations_telegram_message ON reservations(telegram_chat_id,telegram_message_id)
  WHERE telegram_chat_id IS NOT NULL AND telegram_message_id IS NOT NULL;