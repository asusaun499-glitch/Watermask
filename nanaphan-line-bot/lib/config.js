import { db } from './firebase.js';

let cache = { t: 0, v: null };

export async function shopConfig() {
  if (cache.v && Date.now() - cache.t < 60000) return cache.v;
  const s = await db.collection('bot_config').doc('shop').get();
  const d = s.exists ? s.data() : {};
  cache = {
    t: Date.now(),
    v: {
      shopName: d.shopName || 'ร้านนานาภัณฑ์ จ.ขอนแก่น',
      rules: d.rules || '',
      paymentWindowMin: Number(d.paymentWindowMin) || 30,
    },
  };
  return cache.v;
}
