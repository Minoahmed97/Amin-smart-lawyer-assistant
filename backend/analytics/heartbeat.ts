/** backend/analytics/heartbeat.ts endpoint disabled in local-only mode; the browser owns local persistence. */
export default async function handler(_req: any, res: any) {
  return res.status(410).json({ error: 'هذا المسار السحابي متوقف في وضع التخزين المحلي.', localOnly: true });
}
