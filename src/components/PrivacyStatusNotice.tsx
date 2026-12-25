import React, { useEffect, useState } from 'react';

type PrivacyNotice = { jobId: string; status: 'masked' | 'none' | 'unavailable'; message: string };

export const PrivacyStatusNotice: React.FC = () => {
  const [notice, setNotice] = useState<PrivacyNotice | null>(null);

  useEffect(() => {
    const handlePrivacyStatus = (event: Event) => {
      const detail = (event as CustomEvent<PrivacyNotice>).detail;
      if (!detail || typeof detail.message !== 'string') return;
      setNotice(detail);
    };
    window.addEventListener('amin-privacy-status', handlePrivacyStatus);
    return () => window.removeEventListener('amin-privacy-status', handlePrivacyStatus);
  }, []);

  if (!notice) return null;
  const warning = notice.status !== 'masked';
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed z-[100] top-3 left-3 right-3 sm:left-auto sm:right-4 sm:max-w-xl rounded-xl border px-4 py-3 shadow-2xl backdrop-blur ${warning ? 'border-amber-500/60 bg-amber-950/95 text-amber-100' : 'border-emerald-500/60 bg-emerald-950/95 text-emerald-100'}`}
      dir="rtl"
    >
      <div className="flex items-start gap-3">
        <span className="text-sm leading-7 flex-1">{notice.message} سيستمر التنفيذ أو الصياغة دون تعطيل.</span>
        <button type="button" onClick={() => setNotice(null)} className="shrink-0 rounded-md px-2 py-1 text-xs font-bold hover:bg-white/10" aria-label="إغلاق التنبيه">إغلاق</button>
      </div>
    </div>
  );
};
