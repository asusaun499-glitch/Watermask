// ตรวจสลิปผ่าน SlipOK  https://api.slipok.com/api/line/apikey/<BRANCH_ID>  (header x-authorization, multipart "files")
// หมายเหตุ: ชื่อฟิลด์ใน response ด้านล่างเขียนแบบป้องกันไว้หลายทาง ให้ตรวจกับ log ตอนทดสอบจริง (ดู README ข้อ 9)

export async function verifySlip(buffer, amount) {
  const key = process.env.SLIPOK_API_KEY, branch = process.env.SLIPOK_BRANCH_ID;
  if (!key || !branch) throw new Error('ยังไม่ได้ตั้งค่า SLIPOK_API_KEY / SLIPOK_BRANCH_ID');
  const fd = new FormData();
  fd.append('files', new Blob([buffer], { type: 'image/jpeg' }), 'slip.jpg');
  fd.append('log', 'true');
  fd.append('amount', String(amount));
  const r = await fetch(`https://api.slipok.com/api/line/apikey/${branch}`, {
    method: 'POST', headers: { 'x-authorization': key }, body: fd,
  });
  const j = await r.json().catch(() => ({}));
  console.log('slipok response', r.status, JSON.stringify(j).slice(0, 600));
  if (!r.ok || !j.success) return { ok: false, code: j.code, message: j.message || `HTTP ${r.status}` };
  const d = j.data || {};
  const rc = d.receiver || {};
  return {
    ok: true,
    transRef: d.transRef,
    amount: Number(d.amount),
    receiverName: [rc.displayName, rc.name].filter(Boolean).join(' '),
    receiverAccounts: [rc.account?.value, rc.proxy?.value, rc.accountNumber].filter(Boolean).map(String),
  };
}

/** ตรวจว่าเงินเข้าบัญชีร้านจริง ถ้าไม่ได้ตั้งค่าอะไรเลยจะ "ไม่ผ่าน" (ปลอดภัยไว้ก่อน) */
export function receiverOk(v) {
  const tail = (process.env.RECEIVER_ACCOUNT_TAIL || '').replace(/\D/g, '');
  const name = (process.env.RECEIVER_NAME || '').trim();
  if (!tail && !name) return false;
  if (tail && v.receiverAccounts.some(a => a.replace(/\D/g, '').includes(tail))) return true;
  if (name && v.receiverName.includes(name)) return true;
  return false;
}
