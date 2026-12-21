CREATE TABLE payment_proofs (
  reservation_id TEXT PRIMARY KEY NOT NULL REFERENCES reservations(id),
  media_type TEXT NOT NULL CHECK(media_type IN ('image/jpeg','image/png','image/webp')),
  file_name TEXT NOT NULL,
  image BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
