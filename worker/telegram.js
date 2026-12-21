import en from '../locales/en.json' with { type: 'json' };
import om from '../locales/om.json' with { type: 'json' };
import am from '../locales/am.json' with { type: 'json' };

const customerResources = { en, om, am };

export function escapeTelegramHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);
}

export function reservationText(reservation) {
  const numbers = Array.isArray(reservation.numbers)
    ? reservation.numbers
    : String(reservation.numbers || '').split(',').filter(Boolean).map(Number);
  const status = reservation.status || 'pending';
  const proofStatus = reservation.proof_uploaded ? 'Received' : 'Not received';
  const reservedAt = reservation.created_at || new Date().toISOString();
  const amount = Number(reservation.amount || 0).toLocaleString('en-ET');

  return [
    '<b>HURISA TICKET reservation</b>',
    `<b>Reference:</b> <code>${escapeTelegramHtml(reservation.id)}</code>`,
    `<b>Customer:</b> ${escapeTelegramHtml(reservation.full_name)}`,
    `<b>Phone:</b> ${escapeTelegramHtml(reservation.phone)}`,
    `<b>Location:</b> ${escapeTelegramHtml(reservation.location)}`,
    `<b>Round:</b> ${escapeTelegramHtml(reservation.round_title)}`,
    `<b>Tickets:</b> ${numbers.map((number) => String(number).padStart(3, '0')).join(', ')}`,
    `<b>Amount:</b> ETB ${amount}`,
    `<b>Reserved:</b> ${escapeTelegramHtml(reservedAt)}`,
    `<b>Payment proof:</b> ${proofStatus}`,
    `<b>Status:</b> ${escapeTelegramHtml(status.toUpperCase())}`,
  ].join('\n');
}

export function reservationKeyboard(reservation) {
  if (reservation.status === 'pending') {
    const buttons = [];
    if (reservation.proof_uploaded) buttons.push({ text: 'Confirm payment', callback_data: `ht:confirm:${reservation.id}` });
    buttons.push({ text: 'Reject reservation', callback_data: `ht:reject:${reservation.id}` });
    return { inline_keyboard: [buttons] };
  }
  if (reservation.status === 'paid') {
    return { inline_keyboard: [[{ text: 'Release tickets', callback_data: `ht:release:${reservation.id}` }]] };
  }
  return { inline_keyboard: [] };
}

export function reservationTransition(action) {
  const transitions = {
    confirm: { from: 'pending', to: 'paid', telegram: 'paid', ticket: 'paid', payment: 'confirmed' },
    reject: { from: 'pending', to: 'rejected', telegram: 'rejected', ticket: 'available', payment: 'rejected' },
    release: { from: 'paid', to: 'rejected', telegram: 'released', ticket: 'available', payment: 'rejected' },
  };
  return transitions[action] || null;
}

export function localizedCustomerText(language, key, values = {}) {
  const selectedLanguage = Object.hasOwn(customerResources, language) ? language : 'en';
  let text = customerResources[selectedLanguage][key] || customerResources.en[key] || key;
  for (const [name, value] of Object.entries(values)) {
    text = text.replaceAll(`{{${name}}}`, String(value));
  }
  return text;
}

export function customerStatusText(reservation) {
  const language = Object.hasOwn(customerResources, reservation.language) ? reservation.language : 'en';
  const numbers = String(reservation.numbers || '').split(',').filter(Boolean)
    .map((number) => String(Number(number)).padStart(3, '0')).join(', ');
  let template;
  if (reservation.status === 'pending') {
    template = reservation.proof_uploaded
      ? 'Payment proof received for reservation {{reference}}. It is awaiting organizer confirmation.'
      : 'Your reservation {{reference}} is awaiting organizer confirmation. Tickets: {{numbers}}.';
  } else if (reservation.status === 'paid') {
    template = 'Reservation {{reference}} is confirmed. Tickets: {{numbers}}.';
  } else if (reservation.status === 'released') {
    template = 'Reservation {{reference}} was released and tickets are available again.';
  } else if (reservation.status === 'expired') {
    template = 'Reservation {{reference}} expired and tickets are available again.';
  } else {
    template = 'Reservation {{reference}} was rejected and tickets are available again.';
  }
  return localizedCustomerText(language, template, { reference: reservation.id, numbers });
}

export async function telegramRequest(env, method, payload) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error('Telegram bot is not configured.');
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => ({}));
  if ((!response.ok || !result.ok) && method === 'editMessageText' && /message is not modified/i.test(result.description || '')) {
    return result.result || true;
  }
  if (!response.ok || !result.ok) throw new Error(result.description || `Telegram ${method} failed.`);
  return result.result;
}

export async function postReservation(env, reservation) {
  if (!env.TELEGRAM_CHANNEL_ID) throw new Error('Telegram reservation channel is not configured.');
  return telegramRequest(env, 'sendMessage', {
    chat_id: env.TELEGRAM_CHANNEL_ID,
    text: reservationText(reservation),
    parse_mode: 'HTML',
    reply_markup: reservationKeyboard(reservation),
  });
}

export async function editReservation(env, reservation) {
  if (!reservation.telegram_chat_id || !reservation.telegram_message_id) {
    throw new Error('Telegram reservation message index is missing.');
  }
  return telegramRequest(env, 'editMessageText', {
    chat_id: reservation.telegram_chat_id,
    message_id: reservation.telegram_message_id,
    text: reservationText(reservation),
    parse_mode: 'HTML',
    reply_markup: reservationKeyboard(reservation),
  });
}

export async function answerTelegramCallback(env, callbackId, text) {
  return telegramRequest(env, 'answerCallbackQuery', {
    callback_query_id: callbackId,
    text,
  });
}