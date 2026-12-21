import { answerTelegramCallback, customerStatusText, editReservation, localizedCustomerText, postReservation, reservationTransition, telegramRequest } from './telegram.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const unauthorized = () => json({ error: 'Administrator authentication required' }, 401);
const fail = (message, status = 400) => json({ error: message }, status);

async function notify(env, text, channel = false) {
  if (!env.TELEGRAM_BOT_TOKEN) return;
  const chat = channel ? env.TELEGRAM_CHANNEL_ID : env.TELEGRAM_ADMIN_CHAT_ID;
  if (!chat) return;
  try {
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text }),
    });
  } catch {}
}

async function adminOk(request, env) {
  const header = request.headers.get('authorization') || '';
  if (!header.startsWith('Basic ') || !env.ADMIN_PASSWORD_SALT) return false;
  try {
    const decoded = atob(header.slice(6));
    const split = decoded.indexOf(':');
    if (split < 1) return false;
    const username = decoded.slice(0, split);
    const password = decoded.slice(split + 1);
    const row = await env.DB.prepare('SELECT password_hash FROM admins WHERE username=?').bind(username).first();
    if (!row) return false;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${env.ADMIN_PASSWORD_SALT}:${password}`));
    const actual = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return actual === row.password_hash;
  } catch {
    return false;
  }
}

async function loadTelegramReservation(db, id) {
  return db.prepare(`SELECT r.id,COALESCE(r.telegram_pending_status,r.telegram_status) AS status,r.expires_at,r.created_at,
      r.telegram_chat_id,r.telegram_message_id,r.telegram_customer_chat_id,r.telegram_customer_sync_pending,r.language,
      c.full_name,c.phone,c.location,rounds.title AS round_title,
      GROUP_CONCAT(t.number) AS numbers,p.amount,
      EXISTS(SELECT 1 FROM payment_proofs pp WHERE pp.reservation_id=r.id) AS proof_uploaded
    FROM reservations r JOIN customers c ON c.id=r.customer_id
    JOIN rounds ON rounds.id=r.round_id
    JOIN reservation_tickets rt ON rt.reservation_id=r.id
    JOIN tickets t ON t.id=rt.ticket_id
    LEFT JOIN payments p ON p.reservation_id=r.id
    WHERE r.id=? GROUP BY r.id`).bind(id).first();
}

async function syncTelegramReservation(db, env, id) {
  const reservation = await loadTelegramReservation(db, id);
  if (!reservation) return false;
  if (reservation.telegram_message_id) {
    await editReservation(env, reservation);
  } else {
    const message = await postReservation(env, reservation);
    reservation.telegram_chat_id = String(message.chat.id);
    reservation.telegram_message_id = message.message_id;
    await db.prepare('UPDATE reservations SET telegram_chat_id=?,telegram_message_id=? WHERE id=?')
      .bind(reservation.telegram_chat_id, reservation.telegram_message_id, id).run();
  }
  await commitPendingTelegramStatus(db, id);
  await db.prepare('UPDATE reservations SET telegram_sync_pending=0 WHERE id=?').bind(id).run();
  return true;
}

async function commitPendingTelegramStatus(db, id) {
  const reservation = await db.prepare('SELECT telegram_pending_status FROM reservations WHERE id=?').bind(id).first();
  const target = reservation?.telegram_pending_status;
  if (!target) return;
  const projection = {
    paid: { status: 'paid', ticket: 'paid', payment: 'confirmed' },
    rejected: { status: 'rejected', ticket: 'available', payment: 'rejected' },
    expired: { status: 'expired', ticket: 'available', payment: 'rejected' },
    released: { status: 'rejected', ticket: 'available', payment: 'rejected' },
  }[target];
  await db.batch([
    db.prepare(`UPDATE reservations SET status=?,telegram_status=?,telegram_pending_status=NULL,telegram_sync_pending=0,
      telegram_customer_sync_pending=CASE WHEN telegram_customer_chat_id IS NULL THEN 0 ELSE 1 END
      WHERE id=? AND telegram_pending_status=?`)
      .bind(projection.status, target, id, target),
    db.prepare("UPDATE tickets SET status=?,reservation_id=CASE WHEN ?='available' THEN NULL ELSE reservation_id END WHERE reservation_id=?")
      .bind(projection.ticket, projection.ticket, id),
    db.prepare('UPDATE payments SET status=? WHERE reservation_id=?').bind(projection.payment, id),
  ]);
}

async function syncTelegramCustomer(db, env, id) {
  const reservation = await loadTelegramReservation(db, id);
  if (!reservation) return false;
  if (!reservation.telegram_customer_chat_id) {
    await db.prepare('UPDATE reservations SET telegram_customer_sync_pending=0 WHERE id=?').bind(id).run();
    return false;
  }
  await telegramRequest(env, 'sendMessage', {
    chat_id: reservation.telegram_customer_chat_id,
    text: customerStatusText(reservation),
  });
  await db.prepare('UPDATE reservations SET telegram_customer_sync_pending=0 WHERE id=?').bind(id).run();
  return true;
}

async function rollbackReservation(db, id, customerId) {
  await db.batch([
    db.prepare('UPDATE tickets SET status=\'available\',reservation_id=NULL WHERE reservation_id=?').bind(id),
    db.prepare('DELETE FROM reservation_tickets WHERE reservation_id=?').bind(id),
    db.prepare('DELETE FROM payment_proofs WHERE reservation_id=?').bind(id),
    db.prepare('DELETE FROM payments WHERE reservation_id=?').bind(id),
    db.prepare('DELETE FROM reservations WHERE id=?').bind(id),
    db.prepare('DELETE FROM customers WHERE id=?').bind(customerId),
  ]);
}

async function expireHolds(db, env) {
  const { results: expired } = await db.prepare("SELECT id FROM reservations WHERE status='pending' AND expires_at<=datetime('now')").all();
  if (!expired.length) return;
  await db.prepare(`UPDATE reservations SET telegram_pending_status='expired',telegram_sync_pending=1
    WHERE status='pending' AND telegram_pending_status IS NULL AND expires_at<=datetime('now')`).run();
  if (env) await syncPendingTelegramReservations(db, env);
}

async function syncPendingTelegramReservations(db, env) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHANNEL_ID) return;
  const { results } = await db.prepare('SELECT id FROM reservations WHERE telegram_sync_pending=1 OR telegram_customer_sync_pending=1 ORDER BY created_at LIMIT 50').all();
  for (const reservation of results) {
    try {
      await syncTelegramReservation(db, env, reservation.id);
    } catch { /* Retry the channel update from the durable sync index. */ }
    try { await syncTelegramCustomer(db, env, reservation.id); }
    catch { /* Retry the customer notice from the durable sync index. */ }
  }
}

async function getRounds(db) {
  return db.prepare(`SELECT r.*,
      (SELECT p.title FROM prizes p WHERE p.round_id=r.id ORDER BY p.position,p.id LIMIT 1) AS prize_title,
      (SELECT p.description FROM prizes p WHERE p.round_id=r.id ORDER BY p.position,p.id LIMIT 1) AS prize_description,
      (SELECT GROUP_CONCAT(t.number) FROM winners w JOIN tickets t ON t.id=w.ticket_id WHERE w.round_id=r.id) AS winner_numbers
    FROM rounds r ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'closed' THEN 1 ELSE 2 END,r.id DESC`).all();
}

async function publicRound(env) {
  await expireHolds(env.DB, env);
  const round = await env.DB.prepare(`SELECT r.*,
      (SELECT p.title FROM prizes p WHERE p.round_id=r.id ORDER BY p.position,p.id LIMIT 1) AS prize_title,
      (SELECT p.description FROM prizes p WHERE p.round_id=r.id ORDER BY p.position,p.id LIMIT 1) AS prize_description
    FROM rounds r WHERE r.status='closed' OR (r.status='open'
      AND (r.opens_at IS NULL OR datetime(r.opens_at)<=datetime('now'))
      AND (r.closes_at IS NULL OR datetime(r.closes_at)>datetime('now')))
    ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END,r.id DESC LIMIT 1`).first();
  if (!round) return { round: null, tickets: [] };
  const { results: tickets } = await env.DB.prepare(`SELECT t.number,
      CASE WHEN EXISTS(SELECT 1 FROM winners w WHERE w.ticket_id=t.id) THEN 'winner' ELSE t.status END AS status
    FROM tickets t WHERE t.round_id=? ORDER BY t.number`).bind(round.id).all();
  return { round, tickets };
}

async function adminOverview(env) {
  await expireHolds(env.DB, env);
  const active = await env.DB.prepare("SELECT * FROM rounds WHERE status='open' ORDER BY id DESC LIMIT 1").first();
  const roundsResult = await getRounds(env.DB);
  let stats = { total_tickets: 0, available_tickets: 0, pending_reservations: 0, paid_reservations: 0, confirmed_amount: 0 };
  if (active) {
    stats = await env.DB.prepare(`SELECT COUNT(*) AS total_tickets,
      SUM(CASE WHEN t.status='available' THEN 1 ELSE 0 END) AS available_tickets,
      (SELECT COUNT(*) FROM reservations WHERE round_id=? AND status='pending') AS pending_reservations,
      (SELECT COUNT(*) FROM reservations WHERE round_id=? AND status='paid') AS paid_reservations,
      COALESCE((SELECT SUM(amount) FROM payments p JOIN reservations r ON r.id=p.reservation_id WHERE r.round_id=? AND p.status='confirmed'),0) AS confirmed_amount
      FROM tickets t WHERE t.round_id=?`).bind(active.id, active.id, active.id, active.id).first();
  }
  return { active_round: active, stats, rounds: roundsResult.results };
}

async function createRound(request, env) {
  if (!await adminOk(request, env)) return unauthorized();
  const body = await request.json();
  if (!body.title?.trim() || !Number.isInteger(body.ticket_quantity) || body.ticket_quantity < 1 || body.ticket_quantity > 5000 || !Number.isInteger(body.ticket_price) || body.ticket_price < 1) return fail('Enter a round name, 1–5000 tickets, and a valid ticket price.');
  const result = await env.DB.prepare('INSERT INTO rounds(title,ticket_quantity,ticket_price,opens_at,closes_at,status) VALUES(?,?,?,?,?,?)')
    .bind(body.title.trim().slice(0, 120), body.ticket_quantity, body.ticket_price, body.opens_at || null, body.closes_at || null, 'draft').run();
  const id = result.meta.last_row_id;
  for (let first = 1; first <= body.ticket_quantity; first += 100) {
    const values = Array.from({ length: Math.min(100, body.ticket_quantity - first + 1) }, (_, index) => `(${id},${first + index})`).join(',');
    await env.DB.prepare(`INSERT INTO tickets(round_id,number) VALUES ${values}`).run();
  }
  if (body.prize_title?.trim()) await env.DB.prepare('INSERT INTO prizes(round_id,title,description,position) VALUES(?,?,?,0)')
    .bind(id, body.prize_title.trim().slice(0, 120), String(body.prize_description || '').slice(0, 500)).run();
  await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('round_created', JSON.stringify({ round_id: id, title: body.title })).run();
  return json({ id }, 201);
}

async function createReservation(request, env) {
  await expireHolds(env.DB, env);
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const minute = Math.floor(Date.now() / 60000);
  const key = `rate:${ip}:${minute}`;
  const count = Number(await env.RATE?.get(key) || 0);
  if (count >= 5) return fail('Too many requests. Try again in a minute.', 429);
  await env.RATE?.put(key, String(count + 1), { expirationTtl: 120 });
  const body = await request.json();
  const language = ['en', 'om', 'am'].includes(body.language) ? body.language : 'en';
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHANNEL_ID) return fail('Reservations are temporarily unavailable because Telegram is not configured.', 503);
  if (typeof body.full_name !== 'string' || typeof body.phone !== 'string' || typeof body.location !== 'string'
    || !body.full_name.trim() || !body.phone.trim() || !body.location.trim()
    || body.full_name.length > 120 || body.phone.length > 32 || body.location.length > 120
    || !Array.isArray(body.numbers) || !/^[\w-]{16,80}$/.test(body.idempotency_key || '')) {
    return fail('Complete your details and choose 1–10 tickets.');
  }
  const numbers = [...new Set(body.numbers)];
  if (!numbers.length || numbers.length > 10 || numbers.some((number) => !Number.isInteger(number))) return fail('Complete your details and choose 1–10 tickets.');
  const existing = await env.DB.prepare('SELECT id,status,telegram_status,expires_at,telegram_message_id,telegram_sync_pending FROM reservations WHERE idempotency_key=?').bind(body.idempotency_key).first();
  if (existing) {
    if (!existing.telegram_message_id || existing.telegram_sync_pending) {
      await env.DB.prepare('UPDATE reservations SET telegram_sync_pending=1 WHERE id=?').bind(existing.id).run();
      try { await syncTelegramReservation(env.DB, env, existing.id); }
      catch { return fail('Telegram is still recording this reservation. Retry shortly.', 503); }
    }
    const { results } = await env.DB.prepare('SELECT t.number FROM reservation_tickets rt JOIN tickets t ON t.id=rt.ticket_id WHERE rt.reservation_id=? ORDER BY t.number').bind(existing.id).all();
    return json({ id: existing.id, status: existing.telegram_status || existing.status, numbers: results.map((item) => item.number), expires_at: existing.expires_at });
  }
  const round = await env.DB.prepare(`SELECT * FROM rounds WHERE status='open'
    AND (opens_at IS NULL OR datetime(opens_at)<=datetime('now'))
    AND (closes_at IS NULL OR datetime(closes_at)>datetime('now'))
    ORDER BY id DESC LIMIT 1`).first();
  if (!round || numbers.some((number) => number < 1 || number > round.ticket_quantity)) return fail('Round unavailable or invalid ticket number.', 409);
  const id = crypto.randomUUID();
  const customer = await env.DB.prepare('INSERT INTO customers(full_name,phone,location) VALUES(?,?,?)').bind(body.full_name.trim().slice(0, 120), body.phone.trim().slice(0, 32), body.location.trim().slice(0, 120)).run();
  const customerId = customer.meta.last_row_id;
  await env.DB.prepare("INSERT INTO reservations(id,round_id,customer_id,status,expires_at,idempotency_key,telegram_sync_pending,language) VALUES(?,?,?,'pending',datetime('now','+24 hours'),?,1,?)").bind(id, round.id, customerId, body.idempotency_key, language).run();
  const held = [];
  for (const number of numbers) {
    const result = await env.DB.prepare(`UPDATE tickets SET status='pending',reservation_id=? WHERE round_id=? AND number=? AND (
      status='available' OR (status='pending' AND reservation_id IN (SELECT id FROM reservations WHERE status='expired'))
    )`).bind(id, round.id, number).run();
    if (!result.meta.changes) {
      await rollbackReservation(env.DB, id, customerId);
      return fail(`Ticket ${String(number).padStart(3, '0')} is no longer available.`, 409);
    }
    await env.DB.prepare('INSERT INTO reservation_tickets(reservation_id,ticket_id) SELECT ?,id FROM tickets WHERE round_id=? AND number=?').bind(id, round.id, number).run();
    held.push(number);
  }
  await env.DB.prepare('INSERT INTO payments(reservation_id,amount,status) VALUES(?,?,?)').bind(id, numbers.length * round.ticket_price, 'pending').run();
  const reservation = await env.DB.prepare("SELECT expires_at FROM reservations WHERE id=?").bind(id).first();
  await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('reservation_created', JSON.stringify({ id, round_id: round.id, numbers })).run();
  let message;
  try {
    const record = await loadTelegramReservation(env.DB, id);
    message = await postReservation(env, record);
    await env.DB.prepare('UPDATE reservations SET telegram_chat_id=?,telegram_message_id=?,telegram_sync_pending=0 WHERE id=?')
      .bind(String(message.chat.id), message.message_id, id).run();
  } catch {
    if (message?.message_id) {
      try { await telegramRequest(env, 'deleteMessage', { chat_id: message.chat.id, message_id: message.message_id }); } catch {}
    }
    await rollbackReservation(env.DB, id, customerId);
    return fail('Telegram could not record this reservation. No tickets were reserved; please try again.', 503);
  }
  return json({ id, status: 'pending', numbers, expires_at: reservation.expires_at,
    payment_instructions: env.PAYMENT_INSTRUCTIONS || localizedCustomerText(language, 'Choose your payment method and include your reservation reference.'),
    telegram_bot_username: env.TELEGRAM_BOT_USERNAME || null,
    language,
  }, 201);
}

async function reservationLookup(env, id) {
  let row = await env.DB.prepare(`SELECT r.id,r.telegram_status AS status,r.expires_at,r.created_at,
      EXISTS(SELECT 1 FROM payment_proofs pp WHERE pp.reservation_id=r.id) AS proof_uploaded
    FROM reservations r WHERE r.id=?`).bind(id).first();
  if (!row) return fail('Reservation reference not found.', 404);
  if (row.status === 'pending' && row.expires_at <= new Date().toISOString().replace('T', ' ').slice(0, 19)) {
    await expireHolds(env.DB, env);
    row = await env.DB.prepare(`SELECT r.id,r.telegram_status AS status,r.expires_at,r.created_at,
      EXISTS(SELECT 1 FROM payment_proofs pp WHERE pp.reservation_id=r.id) AS proof_uploaded
      FROM reservations r WHERE r.id=?`).bind(id).first();
  }
  const { results } = await env.DB.prepare('SELECT t.number FROM reservation_tickets rt JOIN tickets t ON t.id=rt.ticket_id WHERE rt.reservation_id=? ORDER BY t.number').bind(id).all();
  return json({ ...row, numbers: results.map((item) => item.number) });
}

async function uploadPaymentProof(request, env, id) {
  const reservation = await env.DB.prepare("SELECT id FROM reservations WHERE id=? AND status='pending' AND expires_at>datetime('now')").bind(id).first();
  if (!reservation) return fail('Reservation is no longer awaiting payment.', 409);
  const form = await request.formData();
  const file = form.get('proof');
  if (!file || typeof file.arrayBuffer !== 'function') return fail('Choose a payment screenshot.');
  if (file.size < 1 || file.size > 1_500_000) return fail('Screenshot must be smaller than 1.5 MB.');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return fail('Upload a JPG, PNG, or WebP image.');
  const image = new Uint8Array(await file.arrayBuffer());
  const isJpeg = image[0] === 0xff && image[1] === 0xd8 && image[2] === 0xff;
  const isPng = image[0] === 0x89 && image[1] === 0x50 && image[2] === 0x4e && image[3] === 0x47;
  const isWebp = image[0] === 0x52 && image[1] === 0x49 && image[2] === 0x46 && image[3] === 0x46
    && image[8] === 0x57 && image[9] === 0x45 && image[10] === 0x42 && image[11] === 0x50;
  if (!(file.type === 'image/jpeg' && isJpeg) && !(file.type === 'image/png' && isPng) && !(file.type === 'image/webp' && isWebp)) return fail('The selected file is not a valid supported image.');
  const fileName = String(file.name || 'payment-proof').replace(/[\r\n\\/]/g, '_').slice(0, 120);
  await env.DB.prepare(`INSERT INTO payment_proofs(reservation_id,media_type,file_name,image) VALUES(?,?,?,?)
    ON CONFLICT(reservation_id) DO UPDATE SET media_type=excluded.media_type,file_name=excluded.file_name,image=excluded.image,created_at=CURRENT_TIMESTAMP`)
    .bind(id, file.type, fileName, image).run();
  await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('payment_proof_uploaded', id).run();
  await env.DB.prepare(`UPDATE reservations SET telegram_sync_pending=1,
    telegram_customer_sync_pending=CASE WHEN telegram_customer_chat_id IS NULL THEN 0 ELSE 1 END WHERE id=?`).bind(id).run();
  try {
    await syncTelegramReservation(env.DB, env, id);
    await syncTelegramCustomer(env.DB, env, id);
  }
  catch { return fail('Payment proof was saved, but Telegram could not be updated yet. Retry shortly.', 503); }
  return json({ ok: true });
}

async function adminPaymentProof(request, env, id) {
  if (!await adminOk(request, env)) return unauthorized();
  const proof = await env.DB.prepare('SELECT media_type,file_name,image FROM payment_proofs WHERE reservation_id=?').bind(id).first();
  if (!proof) return fail('Payment screenshot not found.', 404);
  return new Response(proof.image, { headers: {
    'content-type': proof.media_type,
    'content-disposition': `inline; filename="${proof.file_name.replace(/["]|[\r\n]/g, '_')}"`,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
  } });
}

async function adminReservations(request, env) {
  if (!await adminOk(request, env)) return unauthorized();
  await expireHolds(env.DB, env);
    const { results } = await env.DB.prepare(`SELECT r.id,r.round_id,r.telegram_status AS status,r.expires_at,r.created_at,c.full_name,c.phone,c.location,
      GROUP_CONCAT(t.number) AS numbers,p.amount,CASE WHEN proof.reservation_id IS NULL THEN 0 ELSE 1 END AS proof_uploaded
    FROM reservations r JOIN customers c ON c.id=r.customer_id
    JOIN reservation_tickets rt ON rt.reservation_id=r.id
    JOIN tickets t ON t.id=rt.ticket_id
    LEFT JOIN payments p ON p.reservation_id=r.id
    LEFT JOIN payment_proofs proof ON proof.reservation_id=r.id
    GROUP BY r.id ORDER BY r.created_at DESC`).all();
  return json(results);
}

async function adminTickets(request, env) {
  if (!await adminOk(request, env)) return unauthorized();
  const { results } = await env.DB.prepare(`SELECT t.number,t.status AS ticket_status,r.title AS round_title,r.status AS round_status,
      c.full_name,c.phone,c.location,rs.id AS reservation_id,rs.telegram_status AS reservation_status
    FROM tickets t JOIN rounds r ON r.id=t.round_id
    LEFT JOIN reservations rs ON rs.id=t.reservation_id
    LEFT JOIN customers c ON c.id=rs.customer_id
    ORDER BY r.id DESC,t.number`).all();
  return json(results);
}

async function applyReservationAction(env, id, action) {
  await expireHolds(env.DB, env);
  const transition = reservationTransition(action);
  if (!transition) return fail('Unsupported reservation action.', 404);
  const current = await env.DB.prepare('SELECT status,telegram_status,telegram_pending_status FROM reservations WHERE id=?').bind(id).first();
  if (!current) return fail('Reservation not found.', 404);
  if (current.telegram_status === transition.telegram || current.telegram_pending_status === transition.telegram) {
    await env.DB.prepare('UPDATE reservations SET telegram_sync_pending=1 WHERE id=?').bind(id).run();
    try {
      await syncTelegramReservation(env.DB, env, id);
      await syncTelegramCustomer(env.DB, env, id);
    }
    catch { return fail('Status is saved; Telegram synchronization will retry shortly.', 503); }
    return json({ ok: true, duplicate: true });
  }
  if (current.telegram_pending_status) return fail('Reservation is no longer awaiting this action.', 409);
  if (current.status !== transition.from) return fail('Reservation is no longer awaiting this action.', 409);
  if (action === 'confirm') {
    const proof = await env.DB.prepare('SELECT reservation_id FROM payment_proofs WHERE reservation_id=?').bind(id).first();
    if (!proof) return fail('A payment screenshot is required before confirming payment.', 409);
  }

  const update = env.DB.prepare(`UPDATE reservations SET telegram_pending_status=?,telegram_sync_pending=1
    WHERE id=? AND status=? AND telegram_pending_status IS NULL${action === 'release' ? '' : " AND expires_at>datetime('now')"}`)
    .bind(transition.telegram, id, transition.from);
  const [changed] = await env.DB.batch([update]);
  if (!changed.meta.changes) {
    const latest = await env.DB.prepare('SELECT telegram_status,telegram_pending_status FROM reservations WHERE id=?').bind(id).first();
    if (latest?.telegram_status === transition.telegram || latest?.telegram_pending_status === transition.telegram) return json({ ok: true, duplicate: true });
    return fail('Reservation is no longer awaiting this action.', 409);
  }
  await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind(`reservation_${action}`, id).run();
  try {
    await syncTelegramReservation(env.DB, env, id);
    await syncTelegramCustomer(env.DB, env, id);
  }
  catch { return fail('Status is saved; Telegram synchronization will retry shortly.', 503); }
  return json({ ok: true });
}

async function reservationAction(request, env, id, action) {
  if (!await adminOk(request, env)) return unauthorized();
  return applyReservationAction(env, id, action);
}

async function telegramWebhook(request, env) {
  const supplied = request.headers.get('x-telegram-bot-api-secret-token') || '';
  if (!env.TELEGRAM_WEBHOOK_SECRET || supplied !== env.TELEGRAM_WEBHOOK_SECRET) return fail('Telegram webhook authentication failed.', 403);
  const update = await request.json();
  const message = update.message;
  const start = message?.text?.match(/^\/start(?:@\w+)?\s+([\w-]{16,80})$/);
  if (start && message.chat?.type === 'private') {
    const reservation = await env.DB.prepare('SELECT id FROM reservations WHERE id=?').bind(start[1]).first();
    if (!reservation) {
      await telegramRequest(env, 'sendMessage', {
        chat_id: message.chat.id,
        text: localizedCustomerText('en', 'Reservation reference not found.'),
      });
      return json({ ok: true });
    }
    await env.DB.prepare(`UPDATE reservations SET telegram_customer_chat_id=?,telegram_customer_sync_pending=1 WHERE id=?`)
      .bind(String(message.chat.id), reservation.id).run();
    await syncTelegramCustomer(env.DB, env, reservation.id);
    return json({ ok: true });
  }
  const callback = update.callback_query;
  if (!callback?.id || !callback.data) return json({ ok: true });
  const match = callback.data.match(/^ht:(confirm|reject|release):([\w-]{1,64})$/);
  const organizerIds = new Set(String(env.TELEGRAM_ORGANIZER_IDS || '').split(',').map((value) => value.trim()).filter(Boolean));
  if (!match || String(callback.message?.chat?.id) !== String(env.TELEGRAM_CHANNEL_ID)
    || !organizerIds.has(String(callback.from?.id))) {
    await answerTelegramCallback(env, callback.id, 'This organizer action is not authorized.');
    return json({ ok: true });
  }
  const indexedMessage = await env.DB.prepare('SELECT telegram_chat_id,telegram_message_id FROM reservations WHERE id=?').bind(match[2]).first();
  if (!indexedMessage || String(indexedMessage.telegram_chat_id) !== String(callback.message.chat.id)
    || Number(indexedMessage.telegram_message_id) !== Number(callback.message.message_id)) {
    await answerTelegramCallback(env, callback.id, 'This reservation message is no longer current.');
    return json({ ok: true });
  }
  const result = await applyReservationAction(env, match[2], match[1]);
  if (!result.ok) {
    const data = await result.json();
    await answerTelegramCallback(env, callback.id, data.error || 'Action failed.');
    if (result.status >= 500) return result;
    return json({ ok: true });
  }
  await answerTelegramCallback(env, callback.id, match[1] === 'confirm' ? 'Payment confirmed.' : match[1] === 'release' ? 'Tickets released.' : 'Reservation rejected.');
  return json({ ok: true });
}

async function assignTickets(request, env) {
  if (!await adminOk(request, env)) return unauthorized();
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHANNEL_ID) return fail('Telegram reservation channel is not configured.', 503);
  const body = await request.json();
  if (!body.full_name?.trim() || !body.phone?.trim() || !body.location?.trim() || !Array.isArray(body.numbers) || !body.numbers.length || body.numbers.length > 10 || body.numbers.some((number) => !Number.isInteger(number))) return fail('Enter customer details and choose 1–10 ticket numbers.');
  const round = body.round_id
    ? await env.DB.prepare("SELECT * FROM rounds WHERE id=? AND status='open'").bind(body.round_id).first()
    : await env.DB.prepare(`SELECT * FROM rounds WHERE status='open'
      AND (opens_at IS NULL OR datetime(opens_at)<=datetime('now'))
      AND (closes_at IS NULL OR datetime(closes_at)>datetime('now'))
      ORDER BY id DESC LIMIT 1`).first();
  if (!round) return fail('No open round is available.', 409);
  const numbers = [...new Set(body.numbers)];
  if (numbers.length !== body.numbers.length || numbers.some((number) => number < 1 || number > round.ticket_quantity)) return fail('Ticket numbers must be unique and in range.');
  const id = crypto.randomUUID();
  const customer = await env.DB.prepare('INSERT INTO customers(full_name,phone,location) VALUES(?,?,?)').bind(body.full_name.trim().slice(0, 120), body.phone.trim().slice(0, 32), body.location.trim().slice(0, 120)).run();
  await env.DB.prepare("INSERT INTO reservations(id,round_id,customer_id,status,expires_at,telegram_sync_pending) VALUES(?,?,?,'pending',datetime('now','+24 hours'),1)").bind(id, round.id, customer.meta.last_row_id).run();
  for (const number of numbers) {
    const held = await env.DB.prepare("UPDATE tickets SET status='pending',reservation_id=? WHERE round_id=? AND number=? AND status='available'").bind(id, round.id, number).run();
    if (!held.meta.changes) {
      await rollbackReservation(env.DB, id, customer.meta.last_row_id);
      return fail(`Ticket ${String(number).padStart(3, '0')} is no longer available.`, 409);
    }
    await env.DB.prepare('INSERT INTO reservation_tickets(reservation_id,ticket_id) SELECT ?,id FROM tickets WHERE round_id=? AND number=?').bind(id, round.id, number).run();
  }
  await env.DB.prepare('INSERT INTO payments(reservation_id,amount,status) VALUES(?,?,?)').bind(id, numbers.length * round.ticket_price, 'pending').run();
  await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('tickets_assigned', JSON.stringify({ id, round_id: round.id, numbers })).run();
  try {
    const record = await loadTelegramReservation(env.DB, id);
    const message = await postReservation(env, record);
    await env.DB.prepare('UPDATE reservations SET telegram_chat_id=?,telegram_message_id=?,telegram_sync_pending=0 WHERE id=?')
      .bind(String(message.chat.id), message.message_id, id).run();
  } catch {
    await rollbackReservation(env.DB, id, customer.meta.last_row_id);
    return fail('Telegram could not record this assignment. No tickets were assigned.', 503);
  }
  return json({ id, numbers, status: 'pending' }, 201);
}

async function roundAction(request, env, id, action) {
  if (!await adminOk(request, env)) return unauthorized();
  const round = await env.DB.prepare('SELECT * FROM rounds WHERE id=?').bind(id).first();
  if (!round) return fail('Round not found.', 404);
  if (action === 'open') {
    const open = await env.DB.prepare("SELECT id FROM rounds WHERE status='open' LIMIT 1").first();
    if (open && Number(open.id) !== Number(id)) return fail('Close the current open round before opening another.', 409);
    await env.DB.prepare("UPDATE rounds SET status='open' WHERE id=? AND status='draft'").bind(id).run();
    await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('round_opened', String(id)).run();
    return json({ ok: true });
  }
  if (action === 'close') {
    await env.DB.prepare("UPDATE rounds SET status='closed' WHERE id=? AND status='open'").bind(id).run();
    await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('round_closed', String(id)).run();
    return json({ ok: true });
  }
  if (action === 'announce') {
    if (round.status !== 'closed') return fail('Close the round before announcing a winner.', 409);
    const body = await request.json();
    if (!Number.isInteger(body.ticket_number)) return fail('Enter the winning ticket number.');
    const ticket = await env.DB.prepare("SELECT id FROM tickets WHERE round_id=? AND number=? AND status='paid'").bind(id, body.ticket_number).first();
    if (!ticket) return fail('Choose a paid ticket in this round.', 409);
    const existing = await env.DB.prepare('SELECT id FROM winners WHERE round_id=? AND ticket_id=?').bind(id, ticket.id).first();
    if (!existing) await env.DB.prepare('INSERT INTO winners(round_id,ticket_id,prize_id,announced_at) VALUES(?,?,(SELECT id FROM prizes WHERE round_id=? ORDER BY position,id LIMIT 1),datetime(\'now\'))').bind(id, ticket.id, id).run();
    await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('winner_announced', JSON.stringify({ round_id: Number(id), ticket_number: body.ticket_number })).run();
    await notify(env, `HURISA TICKET winner announced: ${String(body.ticket_number).padStart(3, '0')}`, true);
    return json({ ok: true });
  }
  return fail('Unsupported round action.', 404);
}

async function handle(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (path === '/api/telegram/webhook' && request.method === 'POST') return telegramWebhook(request, env);
  if (path === '/api/rounds' && request.method === 'GET') return json(await publicRound(env));
  if (path === '/api/rounds' && request.method === 'POST') return createRound(request, env);
  if (path === '/api/reservations' && request.method === 'POST') return createReservation(request, env);
  const lookup = path.match(/^\/api\/reservations\/([\w-]+)$/);
  if (lookup && request.method === 'GET') return reservationLookup(env, lookup[1]);
  const proofUpload = path.match(/^\/api\/reservations\/([\w-]+)\/proof$/);
  if (proofUpload && request.method === 'POST') return uploadPaymentProof(request, env, proofUpload[1]);
  if (path === '/api/admin/overview' && request.method === 'GET') {
    if (!await adminOk(request, env)) return unauthorized();
    return json(await adminOverview(env));
  }
  if (path === '/api/admin/reservations' && request.method === 'GET') return adminReservations(request, env);
  const adminProof = path.match(/^\/api\/admin\/reservations\/([\w-]+)\/proof$/);
  if (adminProof && request.method === 'GET') return adminPaymentProof(request, env, adminProof[1]);
  if (path === '/api/admin/tickets' && request.method === 'GET') return adminTickets(request, env);
  if (path === '/api/admin/assign' && request.method === 'POST') return assignTickets(request, env);
  const reservation = path.match(/^\/api\/admin\/reservations\/([\w-]+)\/(confirm|reject|release)$/);
  if (reservation && request.method === 'POST') return reservationAction(request, env, reservation[1], reservation[2]);
  const round = path.match(/^\/api\/admin\/rounds\/(\d+)\/(open|close|announce)$/);
  if (round && request.method === 'POST') return roundAction(request, env, round[1], round[2]);
  return fail('Not found.', 404);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin') || '';
    const allowedOrigin = env.PUBLIC_ORIGIN || '*';
    if (allowedOrigin !== '*' && origin && origin !== allowedOrigin) return fail('Origin not allowed.', 403);
    let response;
    try {
      response = await handle(request, env);
    } catch (error) {
      response = json({ error: 'Request failed.' }, 500);
    }
    const headers = new Headers(response.headers);
    headers.set('access-control-allow-origin', allowedOrigin === '*' ? '*' : allowedOrigin);
    headers.set('access-control-allow-methods', 'GET,POST,PATCH,OPTIONS');
    headers.set('access-control-allow-headers', 'content-type,authorization,x-telegram-bot-api-secret-token');
    headers.set('vary', 'origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
  async scheduled(_controller, env) {
    await expireHolds(env.DB, env);
    await syncPendingTelegramReservations(env.DB, env);
  },
};
