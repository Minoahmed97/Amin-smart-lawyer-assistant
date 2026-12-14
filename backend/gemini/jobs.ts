/** Legacy durable job endpoint disabled in local-only mode. */
export default async function handler(_req: any, res: any) {
  return res.status(410).json({
    error: 'تم إيقاف سجل المهام السحابي والطابور الخلفي. تُنفذ المهام الآن من المتصفح وتُحفظ نقاط الاستكمال محلياً.',
    localOnly: true,
  });
}
