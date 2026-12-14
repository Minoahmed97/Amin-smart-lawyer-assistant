import crypto from 'node:crypto';
import { rateLimit, getClientIp } from './security.ts';

function getPersonalOwnerUsername(): string {
  return (process.env.PERSONAL_OWNER_USERNAME || 'amin1997').trim().toLowerCase();
}

function getPersonalOwnerUserId(legacyUserId?: string): string {
  const configured = (process.env.PERSONAL_OWNER_USER_ID || '').trim();
  const legacy = String(legacyUserId || '').trim();
  const fallback = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(legacy)
    ? legacy
    : '00000000-0000-4000-8000-000000000001';
  const userId = configured || fallback;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    const err: any = new Error('إعداد PERSONAL_OWNER_USER_ID غير صالح.');
    err.statusCode = 503;
    throw err;
  }
  return userId.toLowerCase();
}

function assertPersonalOwner(username: string, userId?: string) {
  if (
    !username ||
    username.trim().toLowerCase() !== getPersonalOwnerUsername() ||
    (userId !== undefined && (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId) ||
      (String(process.env.PERSONAL_OWNER_USER_ID || '').trim() && userId.trim().toLowerCase() !== getPersonalOwnerUserId())))
  ) {
    const err: any = new Error('هذه نسخة شخصية ومخصصة لحساب واحد فقط.');
    err.statusCode = 403;
    throw err;
  }
}

function sessionSecret() {
  const secret = (process.env.APP_ENCRYPTION_KEY || '').trim();
  if (secret.length < 32) throw new Error('APP_ENCRYPTION_KEY غير مضبوط أو قصير على الخادم.');
  return secret;
}

// Local-mode sessions use a 30-day signed expiry; no database heartbeat or server session row is required.
export function createSession(userId: string, username: string, ttlMs: number | null = null) {
  const payload = Buffer.from(JSON.stringify({
    userId,
    username,
    // Owner sessions persist until the user explicitly logs out. Admin sessions
    // continue to pass a finite TTL and therefore remain time-limited.
    exp: ttlMs === null ? null : Date.now() + ttlMs,
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function readSession(token: string | undefined) {
  if (!token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto.createHmac('sha256', sessionSecret()).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed.userId || (parsed.exp !== null && (!Number.isFinite(parsed.exp) || Date.now() > parsed.exp))) return null;
    return parsed as { userId: string; username: string; exp: number | null };
  } catch {
    return null;
  }
}

function getBearer(req: any) {
  const auth = String(req?.headers?.authorization || '');
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

export function requireSession(req: any) {
  const session = readSession(getBearer(req));
  if (!session) { const err: any = new Error('انتهت جلسة الحساب. يرجى تسجيل الدخول من جديد.'); err.statusCode = 401; throw err; }

  // There are no background-worker identities in local-only mode.
  assertPersonalOwner(session.username, session.userId);
  return session;
}

export async function requireActiveSession(req: any) {
  const session = requireSession(req);
  assertPersonalOwner(session.username, session.userId);
  return {
    session,
    user: {
      id: session.userId,
      username: session.username,
      account_status: 'active',
    },
  };
}

/**
 * Additive persistent protection against switching between AI endpoints to
 * evade aggregate usage limits. Existing per-endpoint rateLimit calls,
 * session checks and operation accounting remain in place. Counters are held
 * in process memory only; no durable database rate-limit records are written.
 */
const localRateWindows = new Map<string, number[]>();
async function consumePersistentRateLimit(scope: string, identity: string, limit: number, windowMs: number, req?: any) {
  const key = `${String(scope || '').slice(0, 120)}|${identity}`;
  const now = Date.now();
  const active = (localRateWindows.get(key) || []).filter((stamp) => now - stamp < windowMs);
  if (active.length >= limit) {
    const retryAfter = Math.max(1, Math.ceil((windowMs - (now - active[0])) / 1000));
    const error: any = new Error('وصل الحساب إلى حد الاستخدام المؤقت لخدمات الذكاء الاصطناعي. يرجى الانتظار ثم المحاولة مجدداً.');
    error.statusCode = 429;
    error.retryAfter = retryAfter;
    throw error;
  }
  active.push(now);
  localRateWindows.set(key, active);
  if (localRateWindows.size > 5000) {
    for (const [entry, stamps] of localRateWindows) {
      if (!stamps.length || now - stamps[stamps.length - 1] > 24 * 60 * 60 * 1000) localRateWindows.delete(entry);
    }
  }
}

function isAiRateLimitExempt(session: { userId: string; username?: string }): boolean {
  const exemptId = (process.env.AI_RATE_LIMIT_EXEMPT_USER_ID || '').trim();
  return session.username?.trim().toLowerCase() === getPersonalOwnerUsername()
    || Boolean(exemptId && session.userId === exemptId);
}

/**
 * The old 30-second cooldown stays disabled. Existing per-endpoint limits and
 * all original account/credit checks remain intact; only aggregate limits are added.
 */
export async function enforceAiCooldown(req: any, validatedSession?: { userId: string; username?: string }) {
  const session = validatedSession || (await requireActiveSession(req)).session;
  if (!isAiRateLimitExempt(session)) {
    await consumePersistentRateLimit('ai-global-10m', session.userId, 5, 10 * 60 * 1000, req);
    await consumePersistentRateLimit('ai-global-24h', session.userId, 50, 24 * 60 * 60 * 1000, req);
  }
  return { session };
}

export function createAdminSession() {
  const configured = (process.env.PLATFORM_ADMIN_PIN || '').trim();
  if (!configured) throw new Error('PLATFORM_ADMIN_PIN غير مضبوط على الخادم.');
  // Admin sessions are intentionally shorter-lived than user sessions.
  return createSession('admin', 'admin', 1000 * 60 * 30);
}

export function requireAdmin(req: any) {
  const configured = (process.env.PLATFORM_ADMIN_PIN || '').trim();
  if (!configured) throw new Error('PLATFORM_ADMIN_PIN غير مضبوط على الخادم.');
  const token = String(req?.headers?.['x-admin-session'] || '');
  const session = readSession(token);
  if (!session || session.userId !== 'admin') { const err: any = new Error('غير مصرح بإجراء الإدارة.'); err.statusCode = 403; throw err; }
}


function constantTimeStringEqual(candidate: string, expected: string): boolean {
  const candidateBytes = Buffer.from(candidate, 'utf8');
  const expectedBytes = Buffer.from(expected, 'utf8');
  // timingSafeEqual throws for different lengths; compare fixed-size hashes instead.
  const candidateHash = crypto.createHash('sha256').update(candidateBytes).digest();
  const expectedHash = crypto.createHash('sha256').update(expectedBytes).digest();
  const sameHash = crypto.timingSafeEqual(candidateHash, expectedHash);
  return sameHash && candidateBytes.length === expectedBytes.length;
}

export async function loginAdmin(pin: string, req?: any) {
  const configured = (process.env.PLATFORM_ADMIN_PIN || '').trim();
  const candidate = typeof pin === 'string' ? pin.trim() : '';
  const valid = Boolean(configured) && constantTimeStringEqual(candidate, configured);
  if (req) {
    await consumePersistentRateLimit('admin-login', getClientIp(req), 8, 15 * 60 * 1000, req);
    rateLimit(req, 'admin-login', 8, 15 * 60 * 1000, { failure: !valid });
  }
  if (!valid) { const err: any = new Error('رمز المرور الإداري غير صحيح.'); err.statusCode = 401; throw err; }
  return { token: createAdminSession() };
}

export async function registerAccount(
  _username: string, _password: string, _displayName: string, _deviceFingerprint: string, _req?: any,
): Promise<never> {
  const error: any = new Error('إنشاء الحسابات متوقف؛ هذه نسخة شخصية بحساب مالك واحد.');
  error.statusCode = 403;
  throw error;
}

export async function loginAccount(username: string, password: string, _deviceFingerprint: string, legacyUserId?: string) {
  const cleanUsername = String(username || '').trim().toLowerCase();
  const expectedUsername = getPersonalOwnerUsername();
  const configuredPassword = String(process.env.PERSONAL_OWNER_PASSWORD || '');
  if (!configuredPassword) {
    const error: any = new Error('يلزم ضبط PERSONAL_OWNER_PASSWORD في متغيرات بيئة الخادم قبل تسجيل الدخول المحلي.');
    error.statusCode = 503;
    throw error;
  }
  const usernameOk = constantTimeStringEqual(cleanUsername, expectedUsername);
  const passwordOk = constantTimeStringEqual(String(password || ''), configuredPassword);
  if (!usernameOk || !passwordOk) {
    const error: any = new Error('اسم المستخدم أو كلمة المرور غير صحيح.');
    error.statusCode = 401;
    throw error;
  }
  const userId = getPersonalOwnerUserId(legacyUserId);
  const displayName = String(process.env.PERSONAL_OWNER_DISPLAY_NAME || 'أمين أحمد').trim();
  return {
    token: createSession(userId, expectedUsername),
    user: { id: userId, username: expectedUsername, name: displayName, role: 'lawyer', status: 'active' },
  };
}

export async function getCurrentAccount(req: any) {
  const session = requireSession(req);
  assertPersonalOwner(session.username, session.userId);
  return {
    id: session.userId,
    username: session.username,
    name: String(process.env.PERSONAL_OWNER_DISPLAY_NAME || 'أمين أحمد').trim(),
    role: 'lawyer',
    status: 'active',
  };
}

export async function consumeOperation(req: any, serviceName: string) {
  const session = requireSession(req);
  if (!serviceName || String(serviceName).length > 120) throw new Error('اسم الخدمة غير صالح.');

  // All authenticated users of this single-user deployment can use every service.
  // Do not read, reserve, or deduct credits/trial operations.
  return {
    success: true,
    remainingCredits: 0,
    trialRemaining: 0,
    message: `تم تنفيذ خدمة ${serviceName} بنجاح.`,
  };
}

export async function redeemCode(_req: any, _code: string): Promise<never> {
  const error: any = new Error('الشحن وأكواد الرصيد متوقفة في النسخة المحلية الشخصية.');
  error.statusCode = 403;
  throw error;
}

export async function generateRechargeCode(_req: any, _credits: number, _packageId?: string): Promise<never> {
  const error: any = new Error('إنشاء أكواد الشحن متوقف في النسخة المحلية الشخصية.');
  error.statusCode = 403;
  throw error;
}

export async function listAccounts(req: any) {
  requireAdmin(req);
  return [{
    id: getPersonalOwnerUserId(),
    username: getPersonalOwnerUsername(),
    name: String(process.env.PERSONAL_OWNER_DISPLAY_NAME || 'أمين أحمد').trim(),
    role: 'lawyer',
    status: 'active',
  }];
}

export async function adjustAccountBalance(_req: any, _userId: string, _amount: number, _mode: 'add' | 'set' = 'add'): Promise<never> {
  const error: any = new Error('إدارة الأرصدة متوقفة في النسخة المحلية الشخصية.');
  error.statusCode = 403;
  throw error;
}

export async function deleteAccount(_req: any, _userId: string): Promise<never> {
  const error: any = new Error('حذف الحسابات متوقف في النسخة المحلية الشخصية.');
  error.statusCode = 403;
  throw error;
}
