import { getKeysStatus } from '../keyRotation.ts';
import { requireAdmin } from '../auth.ts';
import { fetchServerCloudGeminiKeys, fetchServerCloudGeminiKeyRuntimeStatuses } from '../serverCredentialConfig.ts';

export default async function handler(req: any, res: any) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  try {
    requireAdmin(req);
    const status = getKeysStatus();

    // The environment key list remains available without any database dependency.
    const cloudKeys = await fetchServerCloudGeminiKeys();
    let runtimeStatuses: Awaited<ReturnType<typeof fetchServerCloudGeminiKeyRuntimeStatuses>> = [];
    try {
      runtimeStatuses = await fetchServerCloudGeminiKeyRuntimeStatuses();
    } catch (runtimeError) {
      console.warn('Could not read optional Gemini key runtime statuses:', String((runtimeError as any)?.message || 'unknown error').slice(0, 300));
    }
    const runtimeByMasked = new Map(runtimeStatuses.map((item) => [item.masked, item]));
    const merged = [...status.keys];
    for (const key of cloudKeys) {
      const masked = key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : '****';
      const runtime = runtimeByMasked.get(masked);
      const existingKey = merged.find((item: any) => item.masked === masked);
      if (existingKey) {
        if (runtime) Object.assign(existingKey, runtime);
        continue;
      }
      merged.push({
        index: merged.length,
        id: `cloud_${merged.length + 1}`,
        name: 'مفتاح بيئة الخادم',
        masked,
        prefix: key.slice(0, 2),
        isActive: true,
        ...(runtime || {}),
      });
    }
    return res.json({
      ok: true,
      ...status,
      keys: merged,
      totalCount: merged.length,
      isConfigured: merged.length > 0,
      rotationEnabled: merged.length > 1,
    });
  } catch (err: any) {
    console.error('Error in keys status handler:', String(err?.message || 'unknown error').slice(0, 300));
    return res.status(err?.statusCode || 500).json({ ok: false, error: err instanceof Error ? err.message : 'حدث خطأ في النظام.' });
  }
}
