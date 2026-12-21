import test from 'node:test';
import assert from 'node:assert/strict';
import { customerStatusText, editReservation, reservationKeyboard, reservationText, reservationTransition } from './telegram.js';

const sampleReservation = {
  id: 'reservation-123',
  full_name: 'Aster <Admin> & Co',
  phone: '+251900000000',
  location: 'Addis & beyond',
  round_title: 'Holiday draw',
  numbers: [7, 42],
  amount: 200,
  created_at: '2026-12-21 10:00:00',
  status: 'pending',
  proof_uploaded: false,
};

test('reservation messages escape customer-provided HTML and include private record fields', () => {
  const text = reservationText(sampleReservation);
  assert.match(text, /Aster &lt;Admin&gt; &amp; Co/);
  assert.match(text, /Addis &amp; beyond/);
  assert.match(text, /Tickets:<\/b> 007, 042/);
  assert.match(text, /Payment proof:<\/b> Not received/);
  assert.match(text, /Status:<\/b> PENDING/);
});

test('pending reservations cannot be confirmed until proof is received', () => {
  assert.deepEqual(reservationKeyboard(sampleReservation).inline_keyboard[0].map((button) => button.text), ['Reject reservation']);
  const withProof = reservationKeyboard({ ...sampleReservation, proof_uploaded: true });
  assert.deepEqual(withProof.inline_keyboard[0].map((button) => button.text), ['Confirm payment', 'Reject reservation']);
});

test('paid reservations expose release, while closed reservations have no controls', () => {
  assert.equal(reservationKeyboard({ ...sampleReservation, status: 'paid' }).inline_keyboard[0][0].text, 'Release tickets');
  assert.deepEqual(reservationKeyboard({ ...sampleReservation, status: 'rejected' }), { inline_keyboard: [] });
});

test('organizer decisions map to the only allowed ticket ownership transitions', () => {
  assert.deepEqual(reservationTransition('confirm'), {
    from: 'pending', to: 'paid', telegram: 'paid', ticket: 'paid', payment: 'confirmed',
  });
  assert.deepEqual(reservationTransition('reject'), {
    from: 'pending', to: 'rejected', telegram: 'rejected', ticket: 'available', payment: 'rejected',
  });
  assert.deepEqual(reservationTransition('release'), {
    from: 'paid', to: 'rejected', telegram: 'released', ticket: 'available', payment: 'rejected',
  });
  assert.equal(reservationTransition('customer_confirm'), null);
});

test('customer status updates use the saved Afaan Oromo or Amharic language', () => {
  const reservation = { id: 'ref-123', numbers: '1,42', status: 'paid', language: 'om' };
  assert.match(customerStatusText(reservation), /Qabannoon ref-123 mirkanaa'eera/);
  assert.match(customerStatusText({ ...reservation, language: 'am' }), /ቦታ ማስያዣ ref-123 ተረጋግጧል/);
  assert.match(customerStatusText({ ...reservation, language: 'am' }), /001, 042/);
});

test('Telegram retries accept an already-applied message edit as synchronized', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, description: 'Bad Request: message is not modified' }), { status: 400 });
  try {
    await assert.doesNotReject(editReservation({ TELEGRAM_BOT_TOKEN: 'test-token' }, {
      ...sampleReservation,
      telegram_chat_id: '-100123',
      telegram_message_id: 42,
    }));
  } finally {
    globalThis.fetch = originalFetch;
  }
});