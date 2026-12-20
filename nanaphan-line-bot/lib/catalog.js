import { db } from './firebase.js';

const COL = 'nanaphan_products';
const num = x => Number(x) || 0;
let cache = { t: 0, items: [] };

/** แปลงสินค้า 1 รายการ เป็นรายการที่ขายได้ (สินค้าแบบมีตัวเลือกจะแตกเป็นตัวเลือกละ 1 รายการ) */
function flatten(p) {
  if (p.botHidden) return [];
  const base = { productId: p.id, sku: p.sku || '', description: p.description || '', category: p.categoryId || '' };
  if (p.type === 'variable' && Array.isArray(p.variants) && p.variants.length) {
    return p.variants.map(v => ({
      ...base, key: `${p.id}::${v.id}`, variantId: v.id, barcode: v.barcode || '',
      name: v.fullName || `${p.name} - ${v.optionName || ''}`, unit: v.unit || p.unit || 'ชิ้น',
      price: num(v.price), stock: Math.max(0, num(v.stock) - num(v.reserved)),
    }));
  }
  return [{
    ...base, key: p.id, variantId: null, barcode: p.barcode || '', name: p.name || '',
    unit: p.unit || 'ชิ้น', price: num(p.price), stock: Math.max(0, num(p.qty) - num(p.reserved)),
  }];
}

export async function loadAll(force = false) {
  if (!force && Date.now() - cache.t < 15000) return cache.items;
  const snap = await db.collection(COL).get();
  cache = { t: Date.now(), items: snap.docs.flatMap(d => flatten({ id: d.id, ...d.data() })) };
  return cache.items;
}

const pub = i => ({
  key: i.key, name: i.name, sku: i.sku, price: i.price, unit: i.unit,
  inStock: i.stock > 0, stockLeft: i.stock, description: i.description || undefined,
});

export async function search(query) {
  const items = await loadAll(true);
  const toks = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!toks.length) return items.slice(0, 8).map(pub);
  return items
    .map(i => {
      const h = `${i.name} ${i.sku} ${i.barcode} ${i.description} ${i.category}`.toLowerCase();
      return { i, s: toks.filter(t => h.includes(t)).length };
    })
    .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 8).map(x => pub(x.i));
}

export async function getByKey(key) {
  const i = (await loadAll(true)).find(x => x.key === key);
  return i ? pub(i) : null;
}

/**
 * ปรับสต็อกแบบ transaction
 * reserve = จองไว้ชั่วคราว (reserved += qty) | release = คืนที่จอง | commit = ตัดสต็อกจริงและคืนที่จอง
 */
export async function adjust(lines, mode) {
  const ids = [...new Set(lines.map(l => l.productId))];
  const refs = ids.map(id => db.collection(COL).doc(id));
  await db.runTransaction(async tx => {
    const snaps = await tx.getAll(...refs);
    const docs = new Map(snaps.map(s => [s.id, s]));
    const out = new Map();
    for (const l of lines) {
      const s = docs.get(l.productId);
      if (!s || !s.exists) throw new Error(`ไม่พบสินค้า ${l.name}`);
      const p = out.get(l.productId) || s.data();
      const holder = l.variantId ? (p.variants || []).find(v => v.id === l.variantId) : p;
      if (!holder) throw new Error(`ไม่พบตัวเลือกสินค้า ${l.name}`);
      const field = l.variantId ? 'stock' : 'qty';
      const have = num(holder[field]), res = num(holder.reserved);
      if (mode === 'reserve') {
        if (have - res < l.qty) throw new Error(`${l.name} เหลือไม่พอ (เหลือ ${Math.max(0, have - res)} ${l.unit})`);
        holder.reserved = res + l.qty;
      } else if (mode === 'release') {
        holder.reserved = Math.max(0, res - l.qty);
      } else {
        holder[field] = Math.max(0, have - l.qty);
        holder.reserved = Math.max(0, res - l.qty);
      }
      out.set(l.productId, p);
    }
    for (const [id, p] of out) {
      p.updatedAt = Date.now();
      if (p.type === 'variable' && Array.isArray(p.variants)) p.qty = p.variants.reduce((a, v) => a + num(v.stock), 0);
      tx.set(db.collection(COL).doc(id), p);
    }
  });
  cache.t = 0;
}
