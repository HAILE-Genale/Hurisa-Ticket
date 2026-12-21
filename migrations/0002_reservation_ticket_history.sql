CREATE TABLE reservation_tickets (
  reservation_id TEXT NOT NULL REFERENCES reservations(id),
  ticket_id INTEGER NOT NULL REFERENCES tickets(id),
  PRIMARY KEY (reservation_id, ticket_id)
);
CREATE INDEX reservation_tickets_ticket_idx ON reservation_tickets(ticket_id);
INSERT INTO reservation_tickets(reservation_id, ticket_id)
SELECT reservation_id, id FROM tickets WHERE reservation_id IS NOT NULL;
