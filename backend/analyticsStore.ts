/** Analytics persistence is disabled in local-only mode. */
export async function recordHeartbeat(_deviceId: string, _role = 'lawyer', _isLawyer = true): Promise<void> {}
export async function recordEvent(
  _type: 'register' | 'use' | 'subscribe',
  _deviceId: string,
  _role = 'lawyer',
  _metadata?: any,
): Promise<void> {}
export function incrementOperationCount(_deviceId?: string): void {}
export async function getAnalyticsSummary() {
  return {
    activeNow: 0,
    totalRegistered: 1,
    totalUsed: 0,
    totalSubscribed: 0,
    totalOperations: 0,
    lawyersCount: 1,
    clientsCount: 0,
    activeSessionsCount: 1,
  };
}
export default async function handler(_req: any, res: any) {
  return res.status(410).json({ ok: false, error: 'تحليلات الاستخدام السحابية متوقفة في وضع التخزين المحلي.' });
}
