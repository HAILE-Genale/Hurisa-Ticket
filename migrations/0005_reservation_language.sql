ALTER TABLE reservations ADD COLUMN language TEXT NOT NULL DEFAULT 'en'
  CHECK(language IN ('en','om','am'));
ALTER TABLE reservations ADD COLUMN telegram_customer_chat_id TEXT;
ALTER TABLE reservations ADD COLUMN telegram_customer_sync_pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE reservations ADD COLUMN telegram_pending_status TEXT
  CHECK(telegram_pending_status IN ('paid','rejected','expired','released'));
CREATE INDEX reservations_customer_telegram ON reservations(telegram_customer_chat_id)
  WHERE telegram_customer_chat_id IS NOT NULL;
