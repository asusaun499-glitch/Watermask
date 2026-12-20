// สร้าง/อัปเดตเอกสาร bot_config/shop จากไฟล์ rules.default.md   ใช้: npm run seed
import fs from 'node:fs';
import { db } from '../lib/firebase.js';

const rules = fs.readFileSync(new URL('../rules.default.md', import.meta.url), 'utf8')
  .split('\n').filter(l => !l.trim().startsWith('#')).join('\n').trim();
await db.collection('bot_config').doc('shop').set({
  shopName: 'ร้านนานาภัณฑ์ จ.ขอนแก่น', paymentWindowMin: 30, rules, updatedAt: Date.now(),
}, { merge: true });
console.log('บันทึก bot_config/shop แล้ว');
