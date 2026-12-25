import React, { useEffect, useState } from 'react';

type PrivacyNotice = { jobId: string; provider?: 'Gemini' | 'Claude'; status: 'masked' | 'none' | 'unavailable'; message: string; counts?: Record<string, number>; total?: number; phase?: 'before-send'; chars?: number; bytes?: number };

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
  const labels: Record<string, string> = { PARTY: 'أسماء الأطراف', NATIONAL_ID: 'أرقام قومية', PHONE: 'أرقام هواتف', ADDRESS: 'عناوين', CASE_NUMBER: 'أرقام قضايا', EMAIL: 'بريد إلكتروني' };
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed z-[100] top-3 left-3 right-3 sm:left-auto sm:right-4 sm:max-w-xl rounded-xl border px-4 py-3 shadow-2xl backdrop-blur ${warning ? 'border-amber-500/60 bg-amber-950/95 text-amber-100' : 'border-emerald-500/60 bg-emerald-950/95 text-emerald-100'}`}
      dir="rtl"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="text-xs font-extrabold tracking-wide">فحص الخصوصية قبل الإرسال إلى {notice.provider || 'Gemini'}</div>
          <div className="text-sm leading-7">{notice.message}</div>
          {notice.status === 'masked' && <div className="text-xs font-bold">عدد العناصر المحجوبة: {notice.total || 0}</div>}
          {notice.provider === 'Claude' && <div className="text-xs font-bold">حجم البيانات بعد الحجب: {(notice.chars || 0).toLocaleString('en-US')} حرفًا — {((notice.bytes || 0) / 1024).toFixed(2)} KB</div>}
          {notice.counts && Object.keys(notice.counts).length > 0 && <div className="flex flex-wrap gap-2 text-xs">{Object.entries(notice.counts).map(([key, count]) => <span key={key} className="rounded-md bg-black/20 px-2 py-1">{labels[key] || key}: {count}</span>)}</div>}
          <div className="text-xs opacity-90">سيستمر التنفيذ أو المراجعة دون تعطيل. تُستعاد البيانات الأصلية محليًا بعد وصول النتيجة. خريطة الاستعادة محفوظة في تخزين المتصفح المحلي وليست مشفرة؛ وقد تبقى بيانات داخل النص الحر لم يتم اكتشافها.</div>
        </div>
        <button type="button" onClick={() => setNotice(null)} className="shrink-0 rounded-md px-2 py-1 text-xs font-bold hover:bg-white/10" aria-label="إغلاق التنبيه">إغلاق</button>
      </div>
    </div>
  );
};
