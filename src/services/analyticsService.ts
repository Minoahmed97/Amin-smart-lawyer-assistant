import { getSessionExpiry, clearSession } from './authService.ts';

export interface PlatformAnalyticsMetrics {
  activeNow: number;
  totalRegistered: number;
  totalUsed: number;
  totalSubscribed: number;
  totalOperations: number;
  lawyersCount: number;
  clientsCount: number;
  lastUpdated: string;
}

let expiryTimer: ReturnType<typeof setTimeout> | null = null;
let tracking = false;

export async function initAnalyticsTracking(onSessionExpired?: () => void): Promise<void> {
  if (typeof window === 'undefined' || tracking) return;
  tracking = true;
  const checkExpiry = () => {
    if (expiryTimer) clearTimeout(expiryTimer);
    const expiresAt = getSessionExpiry();
    if (!expiresAt) return;
    expiryTimer = setTimeout(() => {
      if (getSessionExpiry() <= Date.now()) {
        clearSession();
        onSessionExpired?.();
      } else checkExpiry();
    }, Math.max(0, expiresAt - Date.now() + 250));
  };
  checkExpiry();
}

export function stopAnalyticsTracking(): void {
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
  tracking = false;
}

export async function recordAnalyticsEvent(
  _type: 'register' | 'use' | 'subscribe',
  _metadata?: Record<string, any>
): Promise<void> {
  // Analytics are intentionally disabled: usage data must remain on this device.
}

export async function fetchPlatformAnalytics(): Promise<PlatformAnalyticsMetrics> {
  return {
    activeNow: 0,
    totalRegistered: 1,
    totalUsed: 0,
    totalSubscribed: 0,
    totalOperations: 0,
    lawyersCount: 1,
    clientsCount: 0,
    lastUpdated: new Date().toLocaleTimeString('ar-EG'),
  };
}
