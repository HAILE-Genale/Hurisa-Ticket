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

async function expireHolds(db) {
  await db.batch([
    db.prepare("UPDATE reservations SET status='expired' WHERE status='pending' AND expires_at<=datetime('now')"),
    db.prepare("UPDATE tickets SET status='available',reservation_id=NULL WHERE status='pending' AND reservation_id IN (SELECT id FROM reservations WHERE status='expired')"),
    db.prepare("UPDATE payments SET status='rejected' WHERE status='pending' AND reservation_id IN (SELECT id FROM reservations WHERE status='expired')"),
  ]);
}

async function getRounds(db) {
  return db.prepare(`SELECT r.*,
      (SELECT p.title FROM prizes p WHERE p.round_id=r.id ORDER BY p.position,p.id LIMIT 1) AS prize_title,
      (SELECT p.description FROM prizes p WHERE p.round_id=r.id ORDER BY p.position,p.id LIMIT 1) AS prize_description,
      (SELECT GROUP_CONCAT(t.number) FROM winners w JOIN tickets t ON t.id=w.ticket_id WHERE w.round_id=r.id) AS winner_numbers
    FROM rounds r ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'closed' THEN 1 ELSE 2 END,r.id DESC`).all();
}

async function publicRound(env) {
  await expireHolds(env.DB);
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
  await expireHolds(env.DB);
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
  await expireHolds(env.DB);
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const minute = Math.floor(Date.now() / 60000);
  const key = `rate:${ip}:${minute}`;
  const count = Number(await env.RATE?.get(key) || 0);
  if (count >= 5) return fail('Too many requests. Try again in a minute.', 429);
  await env.RATE?.put(key, String(count + 1), { expirationTtl: 120 });
  const body = await request.json();
  if (!Array.isArray(body.numbers)) return fail('Complete your details and choose 1–10 tickets.');
  const numbers = [...new Set(body.numbers)];
  if (!body.full_name?.trim() || !body.phone?.trim() || !body.location?.trim() || !numbers.length || numbers.length > 10 || numbers.some((number) => !Number.isInteger(number))) return fail('Complete your details and choose 1–10 tickets.');
  const round = await env.DB.prepare(`SELECT * FROM rounds WHERE status='open'
    AND (opens_at IS NULL OR datetime(opens_at)<=datetime('now'))
    AND (closes_at IS NULL OR datetime(closes_at)>datetime('now'))
    ORDER BY id DESC LIMIT 1`).first();
  if (!round || numbers.some((number) => number < 1 || number > round.ticket_quantity)) return fail('Round unavailable or invalid ticket number.', 409);
  const id = crypto.randomUUID();
  const customer = await env.DB.prepare('INSERT INTO customers(full_name,phone,location) VALUES(?,?,?)').bind(body.full_name.trim().slice(0, 120), body.phone.trim().slice(0, 32), body.location.trim().slice(0, 120)).run();
  const customerId = customer.meta.last_row_id;
  await env.DB.prepare("INSERT INTO reservations(id,round_id,customer_id,status,expires_at) VALUES(?,?,?,'pending',datetime('now','+24 hours'))").bind(id, round.id, customerId).run();
  const held = [];
  for (const number of numbers) {
    const result = await env.DB.prepare(`UPDATE tickets SET status='pending',reservation_id=? WHERE round_id=? AND number=? AND (
      status='available' OR (status='pending' AND reservation_id IN (SELECT id FROM reservations WHERE status='expired'))
    )`).bind(id, round.id, number).run();
    if (!result.meta.changes) {
      if (held.length) await env.DB.prepare(`UPDATE tickets SET status='available',reservation_id=NULL WHERE reservation_id=?`).bind(id).run();
      await env.DB.prepare("UPDATE reservations SET status='rejected' WHERE id=?").bind(id).run();
      return fail(`Ticket ${String(number).padStart(3, '0')} is no longer available.`, 409);
    }
    await env.DB.prepare('INSERT INTO reservation_tickets(reservation_id,ticket_id) SELECT ?,id FROM tickets WHERE round_id=? AND number=?').bind(id, round.id, number).run();
    held.push(number);
  }
  await env.DB.prepare('INSERT INTO payments(reservation_id,amount,status) VALUES(?,?,?)').bind(id, numbers.length * round.ticket_price, 'pending').run();
  const reservation = await env.DB.prepare("SELECT expires_at FROM reservations WHERE id=?").bind(id).first();
  await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('reservation_created', JSON.stringify({ id, round_id: round.id, numbers })).run();
  await notify(env, `New reservation ${id.slice(0, 8)} · ${numbers.length} ticket(s) · ${body.full_name.trim().slice(0, 80)}`);
  return json({ id, status: 'pending', numbers, expires_at: reservation.expires_at, payment_instructions: env.PAYMENT_INSTRUCTIONS || 'Complete payment using the organizer’s published payment method. Include your reservation reference in the payment note.' }, 201);
}

async function reservationLookup(env, id) {
  const row = await env.DB.prepare(`SELECT r.id,r.status,r.expires_at,r.created_at,
      EXISTS(SELECT 1 FROM payment_proofs pp WHERE pp.reservation_id=r.id) AS proof_uploaded
    FROM reservations r WHERE r.id=?`).bind(id).first();
  if (!row) return fail('Reservation reference not found.', 404);
  if (row.status === 'pending' && row.expires_at <= new Date().toISOString().replace('T', ' ').slice(0, 19)) {
    await expireHolds(env.DB);
    row.status = 'expired';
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
  await expireHolds(env.DB);
    const { results } = await env.DB.prepare(`SELECT r.id,r.round_id,r.status,r.expires_at,r.created_at,c.full_name,c.phone,c.location,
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
      c.full_name,c.phone,c.location,rs.id AS reservation_id,rs.status AS reservation_status
    FROM tickets t JOIN rounds r ON r.id=t.round_id
    LEFT JOIN reservations rs ON rs.id=t.reservation_id
    LEFT JOIN customers c ON c.id=rs.customer_id
    ORDER BY r.id DESC,t.number`).all();
  return json(results);
}

async function reservationAction(request, env, id, action) {
  if (!await adminOk(request, env)) return unauthorized();
  await expireHolds(env.DB);
  const nextStatus = action === 'confirm' ? 'paid' : 'rejected';
  const ticketStatus = action === 'confirm' ? 'paid' : 'available';
  if (action === 'confirm') {
    const proof = await env.DB.prepare('SELECT reservation_id FROM payment_proofs WHERE reservation_id=?').bind(id).first();
    if (!proof) return fail('A payment screenshot is required before confirming payment.', 409);
  }
  const result = await env.DB.prepare("UPDATE reservations SET status=? WHERE id=? AND status='pending' AND expires_at>datetime('now')").bind(nextStatus, id).run();
  if (!result.meta.changes) return fail('Reservation is no longer pending.', 409);
  await env.DB.batch([
    env.DB.prepare('UPDATE tickets SET status=?,reservation_id=CASE WHEN ?="available" THEN NULL ELSE reservation_id END WHERE reservation_id=?').bind(ticketStatus, ticketStatus, id),
    env.DB.prepare('UPDATE payments SET status=? WHERE reservation_id=?').bind(action === 'confirm' ? 'confirmed' : 'rejected', id),
    env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind(`reservation_${action}`, id),
  ]);
  await notify(env, `Reservation ${id.slice(0, 8)} ${action === 'confirm' ? 'confirmed' : 'rejected'}`, true);
  return json({ ok: true });
}

async function assignTickets(request, env) {
  if (!await adminOk(request, env)) return unauthorized();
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
  await env.DB.prepare("INSERT INTO reservations(id,round_id,customer_id,status,expires_at) VALUES(?,?,?,'pending',datetime('now','+24 hours'))").bind(id, round.id, customer.meta.last_row_id).run();
  for (const number of numbers) {
    const held = await env.DB.prepare("UPDATE tickets SET status='pending',reservation_id=? WHERE round_id=? AND number=? AND status='available'").bind(id, round.id, number).run();
    if (!held.meta.changes) {
      await env.DB.prepare("UPDATE tickets SET status='available',reservation_id=NULL WHERE reservation_id=?").bind(id).run();
      await env.DB.prepare("UPDATE reservations SET status='rejected' WHERE id=?").bind(id).run();
      return fail(`Ticket ${String(number).padStart(3, '0')} is no longer available.`, 409);
    }
    await env.DB.prepare('INSERT INTO reservation_tickets(reservation_id,ticket_id) SELECT ?,id FROM tickets WHERE round_id=? AND number=?').bind(id, round.id, number).run();
  }
  await env.DB.prepare('INSERT INTO payments(reservation_id,amount,status) VALUES(?,?,?)').bind(id, numbers.length * round.ticket_price, 'pending').run();
  await env.DB.prepare('INSERT INTO activity_logs(action,details) VALUES(?,?)').bind('tickets_assigned', JSON.stringify({ id, round_id: round.id, numbers })).run();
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
  const reservation = path.match(/^\/api\/admin\/reservations\/([\w-]+)\/(confirm|reject)$/);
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
    headers.set('access-control-allow-headers', 'content-type,authorization');
    headers.set('vary', 'origin');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
};
