import { expireStale } from '../lib/orders.js';

export default async function handler(req, res) {
  if (process.env.CRON_SECRET && req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).end();
  res.status(200).json({ expired: await expireStale() });
}
