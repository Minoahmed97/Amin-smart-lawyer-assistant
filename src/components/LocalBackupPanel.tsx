import React, { useRef, useState } from 'react';
import { createEncryptedLocalBackup, restoreEncryptedLocalBackup } from '../utils/localBackupService.ts';

export const LocalBackupPanel: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const createBackup = async () => {
    if (passphrase.length < 8) { setMessage('اكتب كلمة مرور لا تقل عن 8 أحرف.'); return; }
    setBusy(true); setMessage('');
    try {
      await createEncryptedLocalBackup(passphrase);
      setMessage('تم إنشاء ملف النسخة الاحتياطية المشفر. احتفظ به وكلمة مروره خارج الهاتف.');
    } catch (error: any) {
      setMessage(error?.message || 'تعذر إنشاء النسخة الاحتياطية.');
    } finally { setBusy(false); }
  };

  const restoreBackup = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) { setMessage('اختر ملف النسخة الاحتياطية أولاً.'); return; }
    if (!passphrase) { setMessage('اكتب كلمة مرور النسخة الاحتياطية.'); return; }
    if (!window.confirm('الاستعادة ستستبدل البيانات المحلية الحالية بالبيانات الموجودة في النسخة. هل تريد المتابعة؟')) return;
    setBusy(true); setMessage('');
    try {
      const result = await restoreEncryptedLocalBackup(file, passphrase);
      setMessage(`تمت الاستعادة: ${result.databases} قواعد بيانات، ${result.records} سجلًا. سيتم تحديث التطبيق الآن.`);
      window.setTimeout(() => window.location.reload(), 1200);
    } catch (error: any) {
      setMessage(error?.message || 'تعذرت استعادة النسخة الاحتياطية.');
    } finally { setBusy(false); }
  };

  return (
    <section className="mx-auto w-full max-w-7xl px-3 pt-3">
      <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3">
        <button type="button" onClick={() => setOpen((value) => !value)} className="flex w-full items-center justify-between gap-3 text-right font-bold text-emerald-200">
          <span>النسخ الاحتياطي المحلي المشفر</span><span>{open ? 'إخفاء' : 'فتح'}</span>
        </button>
        {open && <div className="mt-3 grid gap-3">
          <p className="text-xs leading-6 text-slate-300">يُنشأ ملف مشفر ببيانات التطبيق المحلية وقواعد IndexedDB المعروفة للتطبيق. لن تُضمّن مفاتيح الدخول أو كلمات المرور أو مفاتيح API. احتفظ بكلمة المرور؛ لا يمكن استعادة الملف بدونها. عند النقل إلى جهاز جديد، استعد النسخة من شاشة الدخول قبل تسجيل الدخول للمحافظة على هوية التخزين المحلية.</p>
          <label className="grid gap-1 text-sm">كلمة مرور النسخة الاحتياطية
            <input type="password" autoComplete="new-password" value={passphrase} onChange={(event) => setPassphrase(event.target.value)} className="rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-white" placeholder="8 أحرف على الأقل" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy || passphrase.length < 8} onClick={() => void createBackup()} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">{busy ? 'جارٍ التنفيذ...' : 'إنشاء نسخة احتياطية'}</button>
            <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} className="rounded-lg border border-white/20 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">اختيار ملف للاستعادة</button>
            <button type="button" disabled={busy || !fileRef.current?.files?.length || !passphrase} onClick={() => void restoreBackup()} className="rounded-lg border border-amber-500/40 bg-amber-800 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">استعادة النسخة</button>
          </div>
          <input ref={fileRef} type="file" accept=".aminbackup,application/vnd.amin.backup+json,.json" className="hidden" onChange={() => setMessage(fileRef.current?.files?.[0]?.name || '')} />
          {message && <p role="status" className="break-words text-xs leading-6 text-amber-200">{message}</p>}
        </div>}
      </div>
    </section>
  );
};
