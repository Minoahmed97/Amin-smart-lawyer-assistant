/**
 * موزّع واجهة برمجة التطبيقات المركزي المشترك بين Nitro والتطوير المحلي
 * 
 * يحافظ هذا الملف على جدول المسارات وسلوك المعالجات القديمة دون إعادة كتابة منطقها.
 */
import reviewsHandler from './reviews.ts';
import broadcastHandler from './broadcast.ts';
import adminAnalyticsHandler from './admin/analytics.ts';
import addKeyHandler from './admin/keys/add.ts';
import deleteKeyHandler from './admin/keys/delete.ts';
import testKeyHandler from './admin/keys/test.ts';
import keysStatusHandler from './admin/keys-status.ts';
import ocrKeysHandler from './admin/ocr-keys.ts';
import ocrFallbackHandler from './admin/ocr-fallback.ts';
import aiHealthHandler from './admin/ai-health.ts';
import packagesHandler from './admin/packages.ts';
import heartbeatHandler from './analytics/heartbeat.ts';
import eventHandler from './analytics/event.ts';
import deconstructHandler from './gemini/deconstruct.ts';
import counterBriefHandler from './gemini/counter-brief.ts';
import aiGenerationJobsHandler from './gemini/jobs.ts';
import localAiTaskHandler from './gemini/localTask.ts';
import qualifyHandler from './gemini/qualify.ts';
import refineHandler from './gemini/refine.ts';
import chatHandler from './gemini/chat.ts';
import geminiOcrHandler from './gemini/ocr.ts';
import workflowTasksHandler from './gemini/workflowTasks.ts';
import ocrHandler from './ocr.ts';
import authHandler from './auth-api.ts';
import legalCasesHandler from './legalCases.ts';
import legalFactsAuditHandler from './legalFactsAudit.ts';

type Handler = (req: any, res: any) => any;

const ROUTES: Record<string, Handler> = {
  '/auth/admin-login': authHandler,
  '/auth/register': authHandler,
  '/auth/login': authHandler,
  '/auth/me': authHandler,
  '/auth/consume': authHandler,
  '/auth/redeem': authHandler,
  '/auth/generate-code': authHandler,
  '/auth/accounts': authHandler,
  '/auth/admin-balance': authHandler,
  '/auth/admin-delete-account': authHandler,
  '/cases': legalCasesHandler,
  '/legal/facts-audit': legalFactsAuditHandler,
  '/reviews': reviewsHandler,
  '/broadcast': broadcastHandler,

  '/admin/analytics': adminAnalyticsHandler,
  '/admin/keys-status': keysStatusHandler,
  '/admin/ocr-keys': ocrKeysHandler,
  '/admin/ocr-fallback': ocrFallbackHandler,
  '/admin/ai-health': aiHealthHandler,
  '/admin/keys/add': addKeyHandler,
  '/admin/keys/delete': deleteKeyHandler,
  '/admin/keys/test': testKeyHandler,
  '/admin/packages': packagesHandler,
  '/admin/packages/reset': packagesHandler,

  '/analytics/heartbeat': heartbeatHandler,
  '/analytics/event': eventHandler,

  '/gemini/deconstruct': deconstructHandler,
  '/gemini/counter-brief': counterBriefHandler,
  '/gemini/jobs': aiGenerationJobsHandler,
  '/gemini/local-task': localAiTaskHandler,
  '/gemini/workflow/start': workflowTasksHandler,
  '/gemini/workflow/status': workflowTasksHandler,
  '/gemini/workflow/cancel': workflowTasksHandler,
  '/gemini/workflow/progress': workflowTasksHandler,
  '/gemini/qualify': qualifyHandler,
  '/gemini/refine': refineHandler,
  '/gemini/chat': chatHandler,
  '/gemini/ocr': geminiOcrHandler,
  '/ocr': ocrHandler,
};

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
  // يدعم المسارات المباشرة القادمة من Nitro أو خادم Express المحلي.
  const queryRoute = req?.query?.route;
  if (queryRoute) return normalizeRoute(queryRoute);

  // يدعم أيضاً الاستدعاء المحلي عبر Express.
  const url = String(req?.url || '').split('?')[0];
  return normalizeRoute(url);
}

export default async function handler(req: any, res: any) {
  const route = getRoute(req);
  if (route.startsWith('/auth/')) {
    req.query = { ...(req.query || {}), subroute: route.slice('/auth/'.length) };
  }

  // الحفاظ على سلوك الاستجابة ودياً لطلبات الفحص المسبق للمتصفح.
  if (req.method === 'OPTIONS') {
    const target = ROUTES[route];
    if (target) return target(req, res);
    return res.status(200).end();
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cache-Control', 'no-store');

  const target = ROUTES[route];
  if (!target) {
    return res.status(404).json({
      error: 'مسار واجهة برمجة التطبيقات غير موجود.',
      route,
    });
  }

  try {
    return await target(req, res);
  } catch (error: any) {
    // عدم تسجيل كائنات الأخطاء الخام: قد تحتوي أخطاء المزود أو قاعدة البيانات على بيانات الطلب أو بيانات الاعتماد.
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
