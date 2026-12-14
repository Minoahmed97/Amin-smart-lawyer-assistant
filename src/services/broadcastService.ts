export interface BroadcastAnnouncement {
  id: string;
  isActive: boolean;
  title: string;
  message: string;
  type: 'info' | 'urgent' | 'offer' | 'welcome';
  updatedAt: string;
  actionUrl?: string;
  actionText?: string;
}

const LOCAL_STORAGE_KEY = 'judicial_admin_broadcast';
const DEFAULT_BROADCAST: BroadcastAnnouncement = {
  id: 'announcement_default',
  isActive: false,
  title: '',
  message: '',
  type: 'info',
  updatedAt: new Date(0).toISOString(),
};

export async function fetchCurrentBroadcast(): Promise<BroadcastAnnouncement> {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return DEFAULT_BROADCAST;
    const value = JSON.parse(raw);
    return value && typeof value.title === 'string' ? value : DEFAULT_BROADCAST;
  } catch { return DEFAULT_BROADCAST; }
}

export async function updateBroadcastAnnouncement(
  data: Omit<BroadcastAnnouncement, 'id' | 'updatedAt'>
): Promise<{ success: boolean; message: string; broadcast?: BroadcastAnnouncement }> {
  const broadcast: BroadcastAnnouncement = {
    ...data,
    id: 'local_announcement',
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(broadcast));
    window.dispatchEvent(new CustomEvent('broadcast_updated', { detail: broadcast }));
    return { success: true, message: 'تم حفظ الإعلان محلياً على هذا الجهاز.', broadcast };
  } catch {
    return { success: false, message: 'تعذر حفظ الإعلان محلياً. تحقق من مساحة التخزين.' };
  }
}
