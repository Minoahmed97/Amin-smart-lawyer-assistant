/**
 * دالة واجهة برمجة التطبيقات المركزية لـ Vercel.
 * تحميل المعالجات عند الطلب لمنع تعطل مسار المصادقة بسبب وحدة تخص مساراً آخر.
 */
export const config = {
  api: { bodyParser: { sizeLimit: '50mb' } },
};

type Handler = (req: any, res: any) => any;
type Loader = () => Promise<{ default: Handler }>;

const lazy = (load: Loader): Handler => async (req, res) => {
  const module = await load();
  return module.default(req, res);
};

const ROUTES: Record<string, Handler> = {
  '/auth/admin-login': lazy(() => import('../backend/auth-api.ts')),
  '/auth/register': lazy(() => import('../backend/auth-api.ts')),
  '/auth/login': lazy(() => import('../backend/auth-api.ts')),
  '/auth/bootstrap-login': lazy(() => import('../backend/auth-api.ts')),
  '/auth/me': lazy(() => import('../backend/auth-api.ts')),
  '/auth/consume': lazy(() => import('../backend/auth-api.ts')),
  '/auth/redeem': lazy(() => import('../backend/auth-api.ts')),
  '/auth/generate-code': lazy(() => import('../backend/auth-api.ts')),
  '/auth/accounts': lazy(() => import('../backend/auth-api.ts')),
  '/auth/admin-balance': lazy(() => import('../backend/auth-api.ts')),
  '/auth/admin-delete-account': lazy(() => import('../backend/auth-api.ts')),
  '/cases': lazy(() => import('../backend/legalCases.ts')),
  '/legal-vault': lazy(() => import('../backend/legalVault.ts')),
  '/legal-vault-files': lazy(() => import('../backend/legalVaultFiles.ts')),
  '/legal/facts-audit': lazy(() => import('../backend/legalFactsAudit.ts')),
  '/reviews': lazy(() => import('../backend/reviews.ts')),
  '/broadcast': lazy(() => import('../backend/broadcast.ts')),
  '/admin/analytics': lazy(() => import('../backend/admin/analytics.ts')),
  '/admin/keys-status': lazy(() => import('../backend/admin/keys-status.ts')),
  '/admin/ocr-keys': lazy(() => import('../backend/admin/ocr-keys.ts')),
  '/admin/ocr-fallback': lazy(() => import('../backend/admin/ocr-fallback.ts')),
  '/admin/ai-health': lazy(() => import('../backend/admin/ai-health.ts')),
  '/admin/keys/add': lazy(() => import('../backend/admin/keys/add.ts')),
  '/admin/keys/delete': lazy(() => import('../backend/admin/keys/delete.ts')),
  '/admin/keys/test': lazy(() => import('../backend/admin/keys/test.ts')),
  '/admin/packages': lazy(() => import('../backend/admin/packages.ts')),
  '/admin/packages/reset': lazy(() => import('../backend/admin/packages.ts')),
  '/analytics/heartbeat': lazy(() => import('../backend/analytics/heartbeat.ts')),
  '/analytics/event': lazy(() => import('../backend/analytics/event.ts')),
  '/gemini/deconstruct': lazy(() => import('../backend/gemini/deconstruct.ts')),
  '/gemini/counter-brief': lazy(() => import('../backend/gemini/counter-brief.ts')),
  '/gemini/jobs': lazy(() => import('../backend/gemini/jobs.ts')),
  '/blob-upload': lazy(() => import('../backend/blobUpload.ts')),
  '/gemini/qualify': lazy(() => import('../backend/gemini/qualify.ts')),
  '/gemini/refine': lazy(() => import('../backend/gemini/refine.ts')),
  '/gemini/chat': lazy(() => import('../backend/gemini/chat.ts')),
  '/gemini/ocr': lazy(() => import('../backend/gemini/ocr.ts')),
  '/ocr': lazy(() => import('../backend/ocr.ts')),
  '/claude/legal-review': lazy(() => import('../backend/claude/legal-review.ts')),
};

// مسار تشخيص مؤقت: يستورد كل وحدة منفردة ويحدد أول وحدة تفشل دون كشف تفاصيل أو أسرار.
const DIAGNOSTIC_MODULES: Array<[string, Loader]> = [
  ['backend/reviews.ts', () => import('../backend/reviews.ts')],
  ['backend/broadcast.ts', () => import('../backend/broadcast.ts')],
  ['backend/admin/analytics.ts', () => import('../backend/admin/analytics.ts')],
  ['backend/admin/keys/add.ts', () => import('../backend/admin/keys/add.ts')],
  ['backend/admin/keys/delete.ts', () => import('../backend/admin/keys/delete.ts')],
  ['backend/admin/keys/test.ts', () => import('../backend/admin/keys/test.ts')],
  ['backend/admin/keys-status.ts', () => import('../backend/admin/keys-status.ts')],
  ['backend/admin/ocr-keys.ts', () => import('../backend/admin/ocr-keys.ts')],
  ['backend/admin/ocr-fallback.ts', () => import('../backend/admin/ocr-fallback.ts')],
  ['backend/admin/ai-health.ts', () => import('../backend/admin/ai-health.ts')],
  ['backend/admin/packages.ts', () => import('../backend/admin/packages.ts')],
  ['backend/analytics/heartbeat.ts', () => import('../backend/analytics/heartbeat.ts')],
  ['backend/analytics/event.ts', () => import('../backend/analytics/event.ts')],
  ['backend/gemini/deconstruct.ts', () => import('../backend/gemini/deconstruct.ts')],
  ['backend/gemini/jobs.ts', () => import('../backend/gemini/jobs.ts')],
  ['backend/gemini/qualify.ts', () => import('../backend/gemini/qualify.ts')],
  ['backend/gemini/refine.ts', () => import('../backend/gemini/refine.ts')],
  ['backend/gemini/chat.ts', () => import('../backend/gemini/chat.ts')],
  ['backend/gemini/ocr.ts', () => import('../backend/gemini/ocr.ts')],
  ['backend/ocr.ts', () => import('../backend/ocr.ts')],
  ['backend/legalCases.ts', () => import('../backend/legalCases.ts')],
  ['backend/legalFactsAudit.ts', () => import('../backend/legalFactsAudit.ts')],
  ['backend/blobUpload.ts', () => import('../backend/blobUpload.ts')],
  ['backend/legalVault.ts', () => import('../backend/legalVault.ts')],
  ['backend/legalVaultFiles.ts', () => import('../backend/legalVaultFiles.ts')],
  ['backend/gemini/counter-brief.ts', () => import('../backend/gemini/counter-brief.ts')],
];

function normalizeRoute(value: unknown): string {
  const raw = Array.isArray(value) ? value.join('/') : String(value || '');
  let route = raw.trim();
  if (!route) return '';
  if (!route.startsWith('/')) route = `/${route}`;
  if (route.startsWith('/api/')) route = route.slice(4);
  else if (route === '/api') route = '/';
  return route.replace(/\/+$/, '') || '/';
}

function getRoute(req: any): string {
  const queryRoute = req?.query?.route;
  if (queryRoute) return normalizeRoute(queryRoute);
  const url = String(req?.url || '').split('?')[0];
  return normalizeRoute(url);
}

export default async function handler(req: any, res: any) {
  const route = getRoute(req);
  if (route.startsWith('/auth/')) {
    req.query = { ...(req.query || {}), subroute: route.slice('/auth/'.length) };
  }

  if (req.method === 'OPTIONS') {
    const target = ROUTES[route];
    if (target) return target(req, res);
    return res.status(200).end();
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cache-Control', 'no-store');

  if (route === '/__diag/import-check') {
    if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    const checked: string[] = [];
    for (const [name, load] of DIAGNOSTIC_MODULES) {
      try {
        await load();
        checked.push(name);
      } catch {
        return res.status(200).json({ ok: false, checked, failedModule: name });
      }
    }
    return res.status(200).json({ ok: true, checked });
  }

  const target = ROUTES[route];
  if (!target) {
    return res.status(404).json({ error: 'مسار واجهة برمجة التطبيقات غير موجود.', route });
  }

  try {
    return await target(req, res);
  } catch (error: any) {
    const statusCode = Number(error?.statusCode) || 500;
    console.error(`Central API error [${req.method} ${route}] status=${statusCode}`);
    if (!res.headersSent) {
      if (error?.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      return res.status(error?.statusCode || 500).json({
        error: error?.statusCode && error.statusCode < 500
          ? (error.message || 'عذراً، حدث خطأ أثناء تنفيذ الطلب.')
          : 'حدث خطأ داخلي في الخادم.',
      });
    }
  }
}
