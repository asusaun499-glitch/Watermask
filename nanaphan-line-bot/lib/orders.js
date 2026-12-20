import { db } from './firebase.js';
import * as cat from './catalog.js';
import { shopConfig } from './config.js';

const O = () => db.collection('bot_orders');
const S = () => db.collection('bot_sessions');
export const money = n => Number(n).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function createOrder(user, items) {
  if (!Array.isArray(items) || !items.length || items.length > 20) throw new Error('รายการสินค้าไม่ถูกต้อง');
  const all = await cat.loadAll(true);
  const lines = [];
  for (const it of items) {
    const qty = Math.floor(Number(it.qty));
    const p = all.find(x => x.key === it.key);
    if (!p) throw new Error(`ไม่พบสินค้า key=${it.key} ให้ค้นสินค้าใหม่ก่อน`);
    if (!(qty >= 1 && qty <= 999)) throw new Error('จำนวนไม่ถูกต้อง');
    const ex = lines.find(l => l.key === p.key);
    if (ex) { ex.qty += qty; ex.lineTotal = ex.qty * ex.price; continue; }
    lines.push({ key: p.key, productId: p.productId, variantId: p.variantId, name: p.name, unit: p.unit, price: p.price, qty, lineTotal: qty * p.price });
  }
  const total = lines.reduce((a, l) => a + l.lineTotal, 0);
  if (!(total > 0)) throw new Error('สินค้ายังไม่ได้ตั้งราคา สั่งซื้อผ่านบอตไม่ได้ ให้เรียกเจ้าของร้าน');

  await cancelPending(user.id);
  await cat.adjust(lines, 'reserve'); // โยน error ถ้าสต็อกไม่พอ

  const cfg = await shopConfig();
  const now = Date.now();
  const th = new Date(now + 7 * 3600e3).toISOString().slice(2, 10).replace(/-/g, '');
  const order = {
    billNo: `LN${th}-${Math.floor(100 + Math.random() * 900)}`,
    userId: user.id, displayName: user.name || '', lines, total,
    status: 'pending', createdAt: now, expiresAt: now + cfg.paymentWindowMin * 60000,
  };
  const ref = O().doc();
  await ref.set(order);
  await S().doc(user.id).set({ lastOrderId: ref.id }, { merge: true });
  return { id: ref.id, ...order };
}

export async function latestOrder(userId) {
  const s = await S().doc(userId).get();
  const id = s.exists && s.data().lastOrderId;
  if (!id) return null;
  const o = await O().doc(id).get();
  return o.exists ? { id: o.id, ...o.data() } : null;
}

async function release(order, status) {
  await cat.adjust(order.lines, 'release');
  await O().doc(order.id).update({ status, closedAt: Date.now() });
}

export async function cancelPending(userId) {
  const o = await latestOrder(userId);
  if (o && o.status === 'pending') { await release(o, 'cancelled'); return o; }
  return null;
}

/** คืนสต็อกที่จองไว้ของบิลที่หมดเวลา (เรียกทุกครั้งที่มีข้อความเข้า + cron วันละครั้ง) */
export async function expireStale() {
  const snap = await O().where('status', '==', 'pending').get();
  let n = 0;
  for (const d of snap.docs) {
    const o = { id: d.id, ...d.data() };
    if (o.expiresAt < Date.now()) {
      try { await release(o, 'expired'); n++; } catch (e) { console.error('expire failed', o.billNo, e.message); }
    }
  }
  return n;
}

/** ยืนยันการชำระ: กันสลิปซ้ำ -> ตัดสต็อกจริง -> ปิดบิล -> ลงบิลขายให้แอปหลังบ้านเห็น */
export async function markPaid(order, slip) {
  const refId = encodeURIComponent(String(slip.transRef));
  await db.collection('bot_slips').doc(refId).create({ orderId: order.id, billNo: order.billNo, amount: slip.amount, at: Date.now() }); // ซ้ำ -> error code 6
  await cat.adjust(order.lines, 'commit');
  await O().doc(order.id).update({ status: 'paid', paidAt: Date.now(), slipRef: slip.transRef });
  await db.collection('nanaphan_sales').add({
    billNo: order.billNo,
    items: order.lines.map(l => ({ id: l.variantId ? `${l.productId}_${l.variantId}` : l.productId, name: l.name, price: l.price, unit: l.unit, qty: l.qty })),
    subtotal: order.total, discount: 0, tax: 0, total: order.total,
    paymentMethod: 'promptpay', received: order.total, change: 0,
    createdAt: Date.now(), source: 'LINE', operatorRole: 'BOT',
  });
}

export function orderText(order) {
  const rows = order.lines.map(l => `• ${l.name} × ${l.qty} ${l.unit} = ฿${money(l.lineTotal)}`).join('\n');
  return `${rows}\nรวม ฿${money(order.total)}`;
}
