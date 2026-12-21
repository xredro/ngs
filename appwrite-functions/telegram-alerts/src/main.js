
/* X-Redro Telegram Alerts: Appwrite Function (Node.js 18+, no dependencies)

   1. Connects a seller to the bot (one-time code, deep link or typed code).
   2. Sends a Telegram message to the seller for: new_order, order_updated (and optionally order_cancelled, additional_payment).
   3. Keeps the bot token and the API key on the server. The website never sees them.

   The Telegram call is the same one as in the test page:
     POST https://api.telegram.org/bot<TOKEN>/sendMessage   { chat_id, text }

   Routes (the path after the function's domain):
     POST /telegram         Telegram webhook (checked with the webhook secret)
     POST /notify           from the order pages (checked against the database)
     POST /link/start | /link/status | /link/test | /link/settings | /link/disconnect    (seller, checked with an Appwrite JWT sent in the body)
*/
const crypto = require('crypto');

const COL = { orders: 'orders', forms: 'form', links: 'telegram_links', events: 'telegram_events', updates: 'order_updates', reviews: 'order_reviews' };
const FRESH_MS = 15 * 60 * 1000;
const CODE_MS = 15 * 60 * 1000;
const EVENTS = ['new_order', 'order_updated', 'order_cancelled', 'additional_payment'];

function getEnv() {
  const e = process.env;
  return {
    BOT_TOKEN: e.TELEGRAM_BOT_TOKEN,
    WEBHOOK_SECRET: e.TELEGRAM_WEBHOOK_SECRET,
    BOT_USERNAME: e.TELEGRAM_BOT_USERNAME,
    API_KEY: e.XREDRO_TELEGRAM_API_KEY,
    SITE_URL: e.SITE_URL || '',
    ALLOWED_ORIGINS: e.ALLOWED_ORIGINS || '',
    NOTIFY_SELLER_ACTIONS: e.NOTIFY_SELLER_ACTIONS || '',
    ENDPOINT: e.APPWRITE_FUNCTION_API_ENDPOINT || 'https://nyc.cloud.appwrite.io/v1',
    PUBLIC_ENDPOINT: e.XREDRO_PUBLIC_ENDPOINT || 'https://nyc.cloud.appwrite.io/v1',   // used for image links Telegram must open
    PROJECT: e.APPWRITE_FUNCTION_PROJECT_ID,
    DB: e.XREDRO_DATABASE_ID || '695c4fce0039f513dc83',
    BUCKET: e.XREDRO_BUCKET_ID || '696825350032fe17c1eb'
  };
}


/* ------------------------------------------------------------------ entry */
module.exports = async ({ req, res, log, error }) => {
  const env = getEnv();
  const cors = corsHeaders(req, env);
  const send = (data, status) => res.json(data, status || 200, cors);
  try {
    const missing = ['BOT_TOKEN', 'WEBHOOK_SECRET', 'BOT_USERNAME', 'API_KEY', 'PROJECT'].filter(k => !env[k]);
    if (missing.length) { error('Missing environment: ' + missing.join(', ')); return send({ ok: false, message: 'The Telegram function is not configured yet.' }, 500); }

    if (req.method === 'OPTIONS') return res.send('', 204, cors);
    const path = String(req.path || '/').replace(/\/+$/, '') || '/';
    if (req.method !== 'POST') return send({ ok: true, service: 'xredro-telegram' });

    let body = {};
    try { body = JSON.parse(req.bodyText || '{}') || {}; } catch (e) { body = {}; }

    if (path === '/telegram') {
      const secret = req.headers['x-telegram-bot-api-secret-token'];
      if (secret !== env.WEBHOOK_SECRET) return res.text('forbidden', 403);
      await telegramWebhook(env, body);
      return send({ ok: true });
    }
    if (path === '/notify') return send(await notify(env, body));
    if (path.startsWith('/link/')) { const r = await linkRoutes(env, path, body); return send(r.data, r.status); }
    return send({ ok: false, message: 'Not found' }, 404);
  } catch (err) {
    error(err && err.stack ? err.stack : String(err));
    return send({ ok: false, message: 'Something went wrong.' }, 500);
  }
};

/* ------------------------------------------------------------------ helpers */
function corsHeaders(req, env) {
  const origin = (req.headers && req.headers.origin) || '';
  const list = env.ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean);
  const allow = !list.length ? '*' : (list.includes(origin) ? origin : list[0]);
  return { 'Access-Control-Allow-Origin': allow, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Vary': 'Origin' };
}
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const naira = n => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });
const clip = (s, n) => { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const parseJson = (v, fb) => { if (v == null || v === '') return fb; if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch (e) { return fb; } };
const validId = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_]{0,35}$/.test(v);
const fresh = iso => { const t = Date.parse(iso || ''); return Number.isFinite(t) && Date.now() - t < FRESH_MS && t - Date.now() < 60000; };
const groupId = id => String(id || '').replace(/(.{4})(?=.)/g, '$1 ');
const sha32 = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);
function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';           // no 0 O 1 I
  return Array.from(crypto.randomBytes(8)).map(b => alphabet[b % alphabet.length]).join('');
}
const normCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/* ------------------------------------------------------------------ Appwrite (server side, API key) */
async function aw(env, method, path, body) {
  const r = await fetch(env.ENDPOINT + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Appwrite-Project': env.PROJECT, 'X-Appwrite-Key': env.API_KEY },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await r.text();
  let data = {}; try { data = text ? JSON.parse(text) : {}; } catch (e) { /* not json */ }
  if (!r.ok) { const err = new Error(data.message || ('Appwrite ' + r.status)); err.code = r.status; throw err; }
  return data;
}
const docPath = (env, col, id) => `/databases/${env.DB}/collections/${col}/documents` + (id ? '/' + encodeURIComponent(id) : '');
async function getDoc(env, col, id) { try { return await aw(env, 'GET', docPath(env, col, id)); } catch (e) { if (e.code === 404) return null; throw e; } }
const createDoc = (env, col, id, data) => aw(env, 'POST', docPath(env, col), { documentId: id, data, permissions: [] });
const updateDoc = (env, col, id, data) => aw(env, 'PATCH', docPath(env, col, id), { data });
async function deleteDoc(env, col, id) { try { await aw(env, 'DELETE', docPath(env, col, id)); } catch (e) { if (e.code !== 404) throw e; } }
async function findOne(env, attribute, value) {
  const q = v => encodeURIComponent(JSON.stringify(v));
  const r = await aw(env, 'GET', docPath(env, COL.links) + `?queries[]=${q({ method: 'equal', attribute, values: [value] })}&queries[]=${q({ method: 'limit', values: [1] })}`);
  return (r.documents && r.documents[0]) || null;
}
async function userFromJwt(env, jwt) {
  if (!jwt || typeof jwt !== 'string') return null;
  const r = await fetch(env.ENDPOINT + '/account', { headers: { 'X-Appwrite-Project': env.PROJECT, 'X-Appwrite-JWT': jwt } });
  if (!r.ok) return null;
  const u = await r.json();
  return u && u.$id ? u : null;
}

/* ------------------------------------------------------------------ Telegram (same call as the test page) */
async function tg(env, method, payload) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  });
  return await r.json().catch(() => ({ ok: false, description: 'Bad reply from Telegram' }));
}
const sendText = (env, chatId, text) => tg(env, 'sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true });

/* ------------------------------------------------------------------ connecting a seller */
async function linkRoutes(env, path, body) {
  const user = await userFromJwt(env, body.jwt);
  if (!user) return { status: 401, data: { ok: false, message: 'Please log in again.' } };
  const link = await getDoc(env, COL.links, user.$id);
  const view = l => l ? { status: l.status || 'waiting', enabled: l.enabled !== false, telegramName: l.telegramName || '', connectedAt: l.connectedAt || '' } : { status: 'none', enabled: true };
  const ok = (extra) => ({ status: 200, data: Object.assign({ ok: true }, extra || {}) });

  if (path === '/link/status') return ok({ link: view(link) });

  if (path === '/link/start') {
    if (link && link.status === 'connected') return ok({ link: view(link) });
    const code = newCode();
    const data = { code, codeExpiresAt: new Date(Date.now() + CODE_MS).toISOString(), status: 'waiting' };
    if (link) await updateDoc(env, COL.links, user.$id, data);
    else await createDoc(env, COL.links, user.$id, Object.assign({ userId: user.$id, chatId: '', enabled: true }, data));
    return ok({ code, expiresAt: data.codeExpiresAt, deepLink: `https://t.me/${env.BOT_USERNAME}?start=${code}`, botUsername: env.BOT_USERNAME });
  }

  if (!link || link.status !== 'connected') return { status: 400, data: { ok: false, message: 'Telegram is not connected yet.' } };

  if (path === '/link/test') {
    const r = await sendText(env, link.chatId, '✅ <b>Test message from X-Redro</b>\nTelegram is connected. New orders and customer changes will appear here.');
    if (!r.ok) return { status: 200, data: { ok: false, message: 'Telegram refused the message: ' + (r.description || 'unknown error') } };
    return ok();
  }
  if (path === '/link/settings') {
    const enabled = body.enabled !== false;
    await updateDoc(env, COL.links, user.$id, { enabled });
    return ok({ link: view(Object.assign({}, link, { enabled })) });
  }
  if (path === '/link/disconnect') {
    await sendText(env, link.chatId, '🔌 Telegram notifications are switched off for your X-Redro store. You can connect again any time in Settings.');
    await deleteDoc(env, COL.links, user.$id);
    return ok();
  }
  return { status: 404, data: { ok: false, message: 'Not found' } };
}

async function telegramWebhook(env, update) {
  const msg = update && update.message;
  if (!msg || !msg.chat || msg.chat.type !== 'private' || typeof msg.text !== 'string') return;
  const chatId = String(msg.chat.id);
  const text = msg.text.trim();
  const parts = text.split(/\s+/);
  const cmd = parts[0].toLowerCase().replace(/@.*$/, '');
  const arg = parts.slice(1).join(' ');

  const help = '👋 <b>X-Redro order alerts</b>\n\nTo connect your store:\n1. Open X-Redro → <b>Settings</b> → <b>Telegram</b>\n2. Tap <b>Connect Telegram</b>\n3. Tap <b>Start</b> here, or send me the 8-character code shown on the page.\n\nCommands: /pause to stop alerts, /resume to start them again.';

  let code = '';
  if (cmd === '/start' && arg) code = normCode(arg);
  else if (!text.startsWith('/') && normCode(text).length === 8) code = normCode(text);

  if (code) {
    const link = await findOne(env, 'code', code);
    const expired = link && (!link.codeExpiresAt || Date.parse(link.codeExpiresAt) < Date.now());
    if (!link || expired || link.status === 'connected') {
      await sendText(env, chatId, '⚠️ That code is not valid any more. Go to X-Redro → Settings → Telegram and tap <b>Connect Telegram</b> to get a new one.');
      return;
    }
    const name = [msg.from && msg.from.first_name, msg.from && msg.from.last_name].filter(Boolean).join(' ') || (msg.from && msg.from.username) || '';
    await updateDoc(env, COL.links, link.$id, { chatId, status: 'connected', enabled: true, code: '', codeExpiresAt: '', telegramName: clip(name, 100), connectedAt: new Date().toISOString() });
    let store = 'your store'; try { const f = await getDoc(env, COL.forms, link.userId); if (f && f.title) store = f.title; } catch (e) { /* ignore */ }
    await sendText(env, chatId, `✅ <b>Connected!</b>\nYou will now get a message here for <b>${esc(store)}</b> when:\n• a customer places an order\n• a customer changes or updates an order\n\nGo back to X-Redro Settings and tap <b>Send test message</b> to check.`);
    return;
  }

  if (cmd === '/pause' || cmd === '/resume') {
    const link = await findOne(env, 'chatId', chatId);
    if (!link) { await sendText(env, chatId, help); return; }
    const enabled = cmd === '/resume';
    await updateDoc(env, COL.links, link.$id, { enabled });
    await sendText(env, chatId, enabled ? '▶️ Alerts are back on.' : '⏸ Alerts paused. Send /resume to turn them back on.');
    return;
  }
  await sendText(env, chatId, help);
}

/* ------------------------------------------------------------------ notifications */
async function notify(env, body) {
  const event = String(body.event || '');
  const orderId = String(body.orderId || '');
  const refId = String(body.refId || '');
  if (!EVENTS.includes(event) || !validId(orderId) || (refId && !validId(refId))) return { ok: false, message: 'Bad request' };
  // cancelling and recording a payment are things the SELLER does (customers cannot), so they stay off unless you turn them on
  if ((event === 'order_cancelled' || event === 'additional_payment') && env.NOTIFY_SELLER_ACTIONS !== 'true') return { ok: true, skipped: 'seller actions are off' };

  const order = await getDoc(env, COL.orders, orderId);
  if (!order || !validId(order.userId)) return { ok: false, message: 'Unknown order' };
  const link = await getDoc(env, COL.links, order.userId);
  if (!link || link.status !== 'connected' || !link.chatId || link.enabled === false) return { ok: true, skipped: 'seller not connected' };

  /* every event is checked against the database, so nobody can make the bot send made-up text or old news */
  let text = '', ref = refId, photos = [];
  const form = await getDoc(env, COL.forms, order.formId || order.userId).catch(() => null);
  const store = (form && form.title) || 'your store';

  if (event === 'new_order') {
    if (!fresh(order.$createdAt)) return { ok: true, skipped: 'not a new order' };
    ref = '';
    text = newOrderText(order, store, env);
    if (order.paymentProof && validId(order.paymentProof)) photos.push(order.paymentProof);
  } else if (event === 'order_cancelled') {
    if (String(order.status).toLowerCase() !== 'cancelled' || !fresh(order.$updatedAt)) return { ok: true, skipped: 'not just cancelled' };
    ref = order.$updatedAt;
    text = cancelledText(order, store, env);
  } else if (event === 'order_updated') {
    const up = refId && await getDoc(env, COL.updates, refId);
    if (!up || up.orderID !== orderId || !fresh(up.createdAt || up.$createdAt)) return { ok: true, skipped: 'update not found or too old' };
    text = updatedText(order, up, store, env);
    photos = parseJson(up.paymentProof, []).filter(validId).slice(0, 3);
  } else if (event === 'additional_payment') {
    const rv = refId && await getDoc(env, COL.reviews, refId);
    if (!rv || rv.orderID !== orderId || rv.decision !== 'payment_verified' || !fresh(rv.createdAt || rv.$createdAt)) return { ok: true, skipped: 'payment record not found or too old' };
    text = paymentText(order, rv, store, env);
  }

  /* claim the event first: the same event can never be sent twice, even if the page calls us twice */
  const eventId = sha32(`${event}:${orderId}:${ref}`);
  try {
    await createDoc(env, COL.events, eventId, { key: clip(`${event}:${orderId}:${ref}`, 120), event, orderId, sellerId: order.userId, createdAt: new Date().toISOString() });
  } catch (e) {
    if (e.code === 409) return { ok: true, skipped: 'already sent' };
    throw e;
  }

  const r = await sendText(env, link.chatId, text);
  if (!r.ok) {
    await deleteDoc(env, COL.events, eventId).catch(() => {});          // let a later retry through
    if (r.error_code === 403) await updateDoc(env, COL.links, order.userId, { status: 'waiting', chatId: '', code: '', lastError: 'Bot was blocked in Telegram' }).catch(() => {});
    else await updateDoc(env, COL.links, order.userId, { lastError: clip(r.description || 'send failed', 200) }).catch(() => {});
    return { ok: false, message: 'Telegram did not accept the message' };
  }
  for (const f of photos) {                                              // payment images, best effort
    const src = `${env.PUBLIC_ENDPOINT}/storage/buckets/${env.BUCKET}/files/${encodeURIComponent(f)}/view?project=${env.PROJECT}`;
    await tg(env, 'sendPhoto', { chat_id: link.chatId, photo: src, caption: 'Payment image · order ' + groupId(order.publicOrderID || order.$id.slice(-6)) }).catch(() => {});
  }
  await updateDoc(env, COL.links, order.userId, { lastSentAt: new Date().toISOString(), lastError: '' }).catch(() => {});
  return { ok: true };
}

/* ------------------------------------------------------------------ message texts (HTML) */
function orderLines(order) {
  const entries = (Array.isArray(order.formData) ? order.formData : []).map(v => parseJson(v, null)).filter(Boolean);
  const info = [], items = []; let productTotal = 0;
  entries.forEach(e => {
    if (e.type === 'product' && Array.isArray(e.value)) e.value.forEach(p => { const q = Number(p.qty) || 0, pr = Number(p.price) || 0; if (q > 0) { items.push(`• ${esc(clip(p.name, 80))} × ${q} — ${naira(q * pr)}`); productTotal += q * pr; } });
    else if (e.type === 'additional_fee') info.push(`${esc(clip(e.label, 40))}: ${esc(clip(e.value, 120))}`);
    else if (e.value != null && String(e.value).trim()) info.push(`<b>${esc(clip(e.label, 40))}:</b> ${esc(clip(e.value, 300))}`);
  });
  return { info, items, fees: Math.max(0, Number(order.totalAmount || 0) - productTotal) };
}
const head = order => `Order <code>${esc(groupId(order.publicOrderID) || order.$id.slice(-6))}</code>`;
const footer = env => `\n\n<a href="${esc(env.SITE_URL.replace(/\/$/, ''))}/orders.html">Open your orders</a>`;

function newOrderText(order, store, env) {
  const { info, items, fees } = orderLines(order);
  return `🛒 <b>New order</b> · ${esc(store)}\n${head(order)}\n\n${items.join('\n') || '(no items)'}` +
    (fees ? `\nFees: ${naira(fees)}` : '') + `\n<b>Total: ${naira(order.totalAmount)}</b>\n\n${info.join('\n')}\n\n` +
    (order.paymentProof ? '💳 Payment image attached below' : '⏳ No payment image yet') + footer(env);
}
function updatedText(order, up, store, env) {
  const lines = [];
  parseJson(up.changes, []).forEach(c => lines.push(Number(c.qty) === 0 ? `➖ Removed ${esc(clip(c.name, 80))}` : `✏️ ${esc(clip(c.name, 80))} → × ${Number(c.qty)}`));
  parseJson(up.infoChanges, []).forEach(c => lines.push(`✏️ ${esc(clip(c.label, 40))}: ${esc(clip(c.from || '—', 120))} → ${esc(clip(c.to, 120))}`));
  const pd = parseJson(up.paymentDetails, {});
  const hasPay = parseJson(up.paymentProof, []).length > 0;
  if (up.changeType === 'payment') lines.push('💳 Customer sent more payment evidence');
  else if (hasPay) lines.push('💳 Payment image attached');
  if (pd && pd.name) lines.push(`Name on payment: ${esc(clip(pd.name, 80))}`);
  const add = Number(up.additionalAmount || 0);
  const money = up.changeType === 'payment' ? '' : `\nTotal: ${naira(up.previousTotal)} → <b>${naira(up.newTotal)}</b> (${add >= 0 ? '+' : '−'}${naira(Math.abs(add))})`;
  return `✏️ <b>Customer updated an order</b> · ${esc(store)}\n${head(order)} · update ${Number(up.seq) || ''}\n\n${lines.join('\n')}${money}` +
    (up.note ? `\n\nNote: ${esc(clip(up.note, 300))}` : '') + (up.changeType === 'payment' ? '' : '\n\n⚠️ Waiting for your approval') + footer(env);
}
function cancelledText(order, store, env) { return `❌ <b>Order cancelled</b> · ${esc(store)}\n${head(order)}\nTotal was ${naira(order.totalAmount)}` + footer(env); }
function paymentText(order, rv, store, env) { return `💰 <b>Payment recorded</b> · ${esc(store)}\n${head(order)}\nAmount received: <b>${naira(rv.amount)}</b>` + footer(env); }
