import crypto from 'node:crypto';

const API = 'https://api.line.me/v2/bot';
const DATA = 'https://api-data.line.me/v2/bot';
const auth = () => ({ Authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}` });

export const text = t => ({ type: 'text', text: String(t).slice(0, 4900) });
export const image = url => ({ type: 'image', originalContentUrl: url, previewImageUrl: url });

/** ตรวจลายเซ็น X-Line-Signature ด้วย raw body (Buffer) */
export function verify(rawBody, signature) {
  const secret = process.env.LINE_CHANNEL_SECRET;
  if (!secret || !signature) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest();
  const given = Buffer.from(signature, 'base64');
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function post(path, body) {
  const r = await fetch(API + path, {
    method: 'POST',
    headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`LINE ${path} ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

export const reply = (replyToken, messages) => post('/message/reply', { replyToken, messages: messages.slice(0, 5) });
export const push = (to, messages) => post('/message/push', { to, messages: messages.slice(0, 5) });

export async function profile(userId) {
  try {
    const r = await fetch(`${API}/profile/${userId}`, { headers: auth() });
    return r.ok ? await r.json() : {};
  } catch { return {}; }
}

export async function content(messageId) {
  const r = await fetch(`${DATA}/message/${messageId}/content`, { headers: auth() });
  if (!r.ok) throw new Error(`LINE content ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

export async function notifyOwner(messages) {
  const to = process.env.OWNER_LINE_USER_ID;
  if (!to) return console.warn('OWNER_LINE_USER_ID ยังไม่ได้ตั้งค่า');
  try { await push(to, Array.isArray(messages) ? messages : [text(messages)]); }
  catch (e) { console.error('notifyOwner failed', e.message); }
}
