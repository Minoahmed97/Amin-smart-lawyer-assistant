import crypto from 'node:crypto';
import { rateLimit, getClientIp } from './security.ts';

function sessionSecret() {
  const secret = (process.env.APP_ENCRYPTION_KEY || '').trim();
  if (secret.length < 32) throw new Error('APP_ENCRYPTION_KEY غير مضبوط أو قصير على الخادم.');
  return secret;
}

// User sessions last 30 minutes by default; the heartbeat refreshes them while active.
export function createSession(userId: string, username: string, ttlMs = 1000 * 60 * 30) {
  const payload = Buffer.from(JSON.stringify({
    userId,
    username,
    exp: Date.now() + ttlMs,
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
    if (!parsed.userId || !parsed.exp || Date.now() > parsed.exp) return null;
    return parsed as { userId: string; username: string; exp: number };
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
  // Login is the only place that restricts which account may enter this deployment.
  // Once authenticated, every service accepts the valid signed session normally.
  return session;
}

export async function requireActiveSession(req: any) {
  const session = requireSession(req);
  const configuredUsername = String(process.env.APP_LOGIN_USERNAME || '').trim();
  const isInternalWorker = session.username === 'background-worker'
    && /^Amin-AI-(?:Background|Durable-Queue)-Worker$/.test(String(req?.headers?.['user-agent'] || ''));
  if (!isInternalWorker && (!configuredUsername || session.username.toLowerCase() !== configuredUsername.toLowerCase())) {
    const error: any = new Error('الجلسة غير مصرح لها باستخدام خدمات المحامي.');
    error.statusCode = 401;
    throw error;
  }
  return {
    session,
    user: {
      id: session.userId,
      username: session.username,
      display_name: session.username,
      role: 'lawyer',
      account_status: 'active',
    },
  };
}

export async function enforceAiCooldown(req: any, validatedSession?: { userId: string }) {
  const _session = validatedSession || requireSession(req);
  // A single-owner deployment uses an in-process safety limiter; no personal
  // activity or case data is written to a cloud database.
  rateLimit(req, 'ai-global-10m', 20, 10 * 60 * 1000);
  rateLimit(req, 'ai-global-24h', 200, 24 * 60 * 60 * 1000);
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
    rateLimit(req, 'admin-login', 8, 15 * 60 * 1000, { failure: !valid });
  }
  if (!valid) { const err: any = new Error('رمز المرور الإداري غير صحيح.'); err.statusCode = 401; throw err; }
  return { token: createAdminSession() };
}

export async function loginAccount(username: string, password: string, _deviceFingerprint: string) {
  const configuredUsername = String(process.env.APP_LOGIN_USERNAME || '').trim();
  const configuredPassword = String(process.env.APP_LOGIN_PASSWORD || '');
  const candidateUsername = String(username || '').trim();
  const candidatePassword = String(password || '');
  if (!configuredUsername || !configuredPassword) {
    const error: any = new Error('يجب ضبط APP_LOGIN_USERNAME وAPP_LOGIN_PASSWORD في Vercel Environment Variables أولاً.');
    error.statusCode = 503;
    throw error;
  }
  const validUsername = constantTimeStringEqual(candidateUsername.toLowerCase(), configuredUsername.toLowerCase());
  const validPassword = constantTimeStringEqual(candidatePassword, configuredPassword);
  if (!validUsername || !validPassword) {
    const error: any = new Error('اسم المستخدم أو كلمة المرور غير صحيح.');
    error.statusCode = 401;
    throw error;
  }
  const userId = crypto.createHash('sha256').update(`amin-personal-owner:${configuredUsername.toLowerCase()}`).digest('hex').slice(0, 32);
  const normalizedId = `${userId.slice(0,8)}-${userId.slice(8,12)}-4${userId.slice(13,16)}-a${userId.slice(17,20)}-${userId.slice(20,32)}`;
  return {
    token: createSession(normalizedId, configuredUsername),
    user: { id: normalizedId, username: configuredUsername, name: configuredUsername, role: 'lawyer', status: 'active' },
  };
}

export async function getCurrentAccount(req: any) {
  const session = requireSession(req);
  const configuredUsername = String(process.env.APP_LOGIN_USERNAME || '').trim();
  if (!configuredUsername || session.username.toLowerCase() !== configuredUsername.toLowerCase()) {
    const error: any = new Error('جلسة الدخول غير صالحة لهذا التطبيق الشخصي.');
    error.statusCode = 401;
    throw error;
  }
  return { id: session.userId, username: configuredUsername, name: configuredUsername, role: 'lawyer', status: 'active' };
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

export async function listAccounts(req: any) {
  requireAdmin(req);
  const username = String(process.env.APP_LOGIN_USERNAME || '').trim();
  if (!username) return [];
  const idHash = crypto.createHash('sha256').update(`amin-personal-owner:${username.toLowerCase()}`).digest('hex').slice(0, 32);
  const id = `${idHash.slice(0,8)}-${idHash.slice(8,12)}-4${idHash.slice(13,16)}-a${idHash.slice(17,20)}-${idHash.slice(20,32)}`;
  return [{ id, username, display_name: username, role: 'lawyer', account_status: 'active' }];
}

