/** Legacy Vercel queue consumer disabled; AI tasks are browser-owned in local-only mode. */
export default async function handler(_req: any, res: any) {
  return res.status(410).json({ error: 'الطابور السحابي متوقف في وضع التخزين المحلي.', localOnly: true });
}
