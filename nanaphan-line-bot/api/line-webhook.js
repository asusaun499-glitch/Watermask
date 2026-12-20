import { waitUntil } from '@vercel/functions';
import * as line from '../lib/line.js';
import * as orders from '../lib/orders.js';
import { chat } from '../lib/agent.js';
import { shopConfig } from '../lib/config.js';
import { verifySlip, receiverOk } from '../lib/slip.js';

export const config = { api: { bodyParser: false } }; // ต้องใช้ raw body ตรวจลายเซ็น LINE

async function raw(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(200).send('ok');
  const body = await raw(req);
  if (!line.verify(body, req.headers['x-line-signature'])) return res.status(401).send('bad signature');
  let data;
  try { data = JSON.parse(body.toString('utf8')); } catch { return res.status(400).end(); }
  res.status(200).send('ok'); // ตอบ LINE ทันที แล้วทำงานต่อเบื้องหลัง
  waitUntil(handleEvents(data.events || []));
}

async function handleEvents(events) {
  orders.expireStale().catch(e => console.error('expireStale', e.message));
  await Promise.all(events.map(async ev => {
    try {
      if (ev.deliveryContext?.isRedelivery) return;
      if (ev.source?.type !== 'user') return;
      await handleEvent(ev);
    } catch (e) {
      console.error('event error', e);
      await send(ev, [line.text('ขออภัยค่ะ ระบบขัดข้องชั่วคราว รอเจ้าของร้านมาตอบนะคะ')]).catch(() => {});
      await line.notifyOwner(`⚠️ บอตผิดพลาด: ${String(e.message).slice(0, 300)}`);
    }
  }));
}

async function send(ev, messages) {
  try { await line.reply(ev.replyToken, messages); }
  catch (e) { console.error('reply failed -> push', e.message); await line.push(ev.source.userId, messages); }
}

async function handleEvent(ev) {
  const userId = ev.source.userId;
  if (ev.type === 'follow') {
    const cfg = await shopConfig();
    return send(ev, [line.text(`สวัสดีค่ะ น้องนานาจาก${cfg.shopName} ยินดีให้บริการค่ะ ถามราคา ดูสินค้า หรือสั่งซื้อได้เลยนะคะ`)]);
  }
  if (ev.type !== 'message') return;
  if (ev.message.type === 'text') {
    const t = ev.message.text.trim().slice(0, 1000);
    if (t === '#myid') return send(ev, [line.text(`userId ของคุณคือ\n${userId}`)]);
    const p = await line.profile(userId);
    const { reply, order } = await chat({ id: userId, name: p.displayName || '' }, t);
    const msgs = [line.text(reply)];
    if (order) {
      const cfg = await shopConfig();
      const qr = `https://promptpay.io/${process.env.PROMPTPAY_ID}/${order.total.toFixed(2)}.png`;
      msgs.push(line.image(qr), line.text(`บิล ${order.billNo}\nยอดชำระ ฿${orders.money(order.total)}\nโอนภายใน ${cfg.paymentWindowMin} นาที แล้วส่งรูปสลิปในแชตนี้ได้เลยค่ะ`));
    }
    return send(ev, msgs);
  }
  if (ev.message.type === 'image') return handleSlip(ev, userId);
  return send(ev, [line.text('ขออภัยค่ะ รับได้เฉพาะข้อความและรูปสลิปนะคะ')]);
}

async function handleSlip(ev, userId) {
  const order = await orders.latestOrder(userId);
  if (!order) return send(ev, [line.text('ยังไม่พบบิลที่รอชำระค่ะ ถ้าต้องการสั่งซื้อ บอกน้องนานาได้เลยนะคะ')]);
  if (order.status === 'paid') return send(ev, [line.text(`บิล ${order.billNo} ชำระเรียบร้อยแล้วค่ะ ขอบคุณค่ะ`)]);
  if (order.status !== 'pending') {
    await line.notifyOwner(`⚠️ ลูกค้า ${order.displayName || userId} ส่งสลิปหลังบิล ${order.billNo} ${order.status === 'expired' ? 'หมดเวลา' : 'ถูกยกเลิก'} กรุณาตรวจสอบเอง`);
    return send(ev, [line.text('บิลนี้หมดเวลาหรือถูกยกเลิกแล้วค่ะ น้องนานาแจ้งเจ้าของร้านให้ตรวจสอบให้แล้วนะคะ')]);
  }

  const img = await line.content(ev.message.id);
  let v;
  try { v = await verifySlip(img, order.total); }
  catch (e) {
    await line.notifyOwner(`⚠️ ตรวจสลิปอัตโนมัติไม่ได้ (${e.message}) บิล ${order.billNo} ฿${orders.money(order.total)} ลูกค้า ${order.displayName || userId} กรุณาตรวจเอง`);
    return send(ev, [line.text('ระบบตรวจสลิปขัดข้องชั่วคราวค่ะ น้องนานาแจ้งเจ้าของร้านให้ตรวจให้แล้วนะคะ')]);
  }

  if (!v.ok) {
    await line.notifyOwner(`⚠️ สลิปไม่ผ่าน บิล ${order.billNo} ฿${orders.money(order.total)} ลูกค้า ${order.displayName || userId}\nเหตุผลจากระบบ: ${v.message} (code ${v.code ?? '-'})`);
    return send(ev, [line.text('ตรวจสลิปไม่ผ่านค่ะ อาจเป็นสลิปซ้ำ ยอดไม่ตรง หรืออ่านไม่ชัด ลองส่งรูปสลิปที่ชัดอีกครั้ง หรือรอเจ้าของร้านตรวจให้นะคะ')]);
  }
  if (Math.abs(v.amount - order.total) > 0.009 || !receiverOk(v)) {
    await line.notifyOwner(`⚠️ สลิปยอด/ผู้รับไม่ตรง บิล ${order.billNo} ควรได้ ฿${orders.money(order.total)} สลิปแสดง ฿${orders.money(v.amount)} ผู้รับ: ${v.receiverName || '-'} ลูกค้า ${order.displayName || userId}`);
    return send(ev, [line.text('ยอดหรือบัญชีผู้รับในสลิปไม่ตรงกับบิลค่ะ น้องนานาแจ้งเจ้าของร้านให้ตรวจสอบแล้วนะคะ')]);
  }

  try { await orders.markPaid(order, v); }
  catch (e) {
    if (e.code === 6) { // ALREADY_EXISTS = สลิปนี้เคยใช้แล้ว
      await line.notifyOwner(`⚠️ สลิปซ้ำ ref ${v.transRef} บิล ${order.billNo} ลูกค้า ${order.displayName || userId}`);
      return send(ev, [line.text('สลิปนี้เคยถูกใช้แล้วค่ะ รอเจ้าของร้านตรวจสอบให้นะคะ')]);
    }
    throw e;
  }
  await send(ev, [line.text(`ได้รับยอด ฿${orders.money(order.total)} เรียบร้อยค่ะ ✅\nบิล ${order.billNo}\nขอบคุณที่อุดหนุนนะคะ ร้านจะเตรียมสินค้าให้ค่ะ`)]);
  await line.notifyOwner(`✅ ออเดอร์ใหม่ ชำระแล้ว\nบิล ${order.billNo}\nลูกค้า: ${order.displayName || userId}\n${orders.orderText(order)}\nอ้างอิงสลิป: ${v.transRef}`);
}
