import React, { useEffect, useMemo, useState } from 'react';
import type { LegalCaseContext } from '../types.ts';
import { getSavedClaudeReviews, runClaudeLegalReview } from '../services/claudeReviewService.ts';

type Props = { userId: string; caseContext?: LegalCaseContext; initialDraftText?: string };
type ReviewOutput = { result: string; model: string; usage: { inputTokens: number; outputTokens: number }; requestBytes: number; requestChars: number };

function section(text: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp('\\[\\[AMIN_' + escaped + '\\]\\]([\\s\\S]*?)\\[\\[/AMIN_' + escaped + '\\]\\]'));
  return match?.[1]?.trim() || '';
}

export const ClaudeLegalReviewView: React.FC<Props> = ({ userId, caseContext, initialDraftText = '' }) => {
  const latestDraft = useMemo(() => {
    const rows = (caseContext?.results || []).filter((item) => item.kind === 'drafting' && item.content?.trim());
    return rows.sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))[0]?.content || '';
  }, [caseContext?.results]);
  const [documentText, setDocumentText] = useState(initialDraftText || latestDraft);
  const [documentType, setDocumentType] = useState(caseContext?.selectedDocumentType || '');
  const [court, setCourt] = useState(caseContext?.court || '');
  const [caseNumber, setCaseNumber] = useState(caseContext?.caseNumber || '');
  const [clientName, setClientName] = useState(caseContext?.clientName || '');
  const [clientRole, setClientRole] = useState(caseContext?.clientRole || '');
  const [opponentName, setOpponentName] = useState(caseContext?.opponentName || '');
  const [clientAddress, setClientAddress] = useState('');
  const [clientPhone, setClientPhone] = useState('');
  const [nationalId, setNationalId] = useState('');
  const [email, setEmail] = useState('');
  const [facts, setFacts] = useState('');
  const [defenses, setDefenses] = useState(caseContext?.defenses || '');
  const [requests, setRequests] = useState(caseContext?.requests || '');
  const [legalSources, setLegalSources] = useState('');
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState<ReviewOutput | null>(null);
  const [error, setError] = useState('');
  const [savedReviews, setSavedReviews] = useState(() => getSavedClaudeReviews(userId));

  useEffect(() => {
    const transferredText = initialDraftText || latestDraft;
    if (transferredText) setDocumentText(transferredText);
  }, [initialDraftText, latestDraft]);

  useEffect(() => {
    if (!caseContext?.caseId) return;
    setDocumentType(caseContext.selectedDocumentType || '');
    setCourt(caseContext.court || '');
    setCaseNumber(caseContext.caseNumber || '');
    setClientName(caseContext.clientName || '');
    setClientRole(caseContext.clientRole || '');
    setOpponentName(caseContext.opponentName || '');
    setDefenses(caseContext.defenses || '');
    setRequests(caseContext.requests || '');
  }, [caseContext?.caseId]);

  const report = output ? section(output.result, 'REVIEW_REPORT') : '';
  const changeLog = output ? section(output.result, 'CHANGELOG') : '';
  const revisedDocument = output ? section(output.result, 'REVISED_DOCUMENT') : '';
  const structuredOutput = Boolean(report || changeLog || revisedDocument);

  const handleReview = async () => {
    if (!documentText.trim()) { setError('أدخل نص المستند أو انقله من شاشة الصياغة أولاً.'); return; }
    setBusy(true);
    setError('');
    setOutput(null);
    try {
      const result = await runClaudeLegalReview({
        documentText,
        caseDetails: [documentType && 'نوع المستند: ' + documentType, court && 'المحكمة: ' + court].filter(Boolean).join('\n'),
        caseNumber,
        clientName,
        clientRole,
        opponentName,
        clientAddress,
        clientPhone,
        nationalId,
        email,
        facts,
        defenses,
        requests,
        legalSources,
        instructions,
      }, userId);
      setOutput(result);
      setSavedReviews(getSavedClaudeReviews(userId));
    } catch (err: any) {
      setError(err?.message || 'تعذرت المراجعة القانونية.');
    } finally {
      setBusy(false);
    }
  };

  const fieldClass = 'w-full rounded-xl border border-slate-600 bg-slate-950 px-3 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-amber-400 focus:outline-none';
  const labelClass = 'mb-1.5 block text-xs font-bold text-amber-200';
  return (
    <div className="mx-auto w-full max-w-7xl space-y-4 px-3 pb-8 sm:px-6 lg:px-8" dir="rtl">
      <div className="rounded-2xl border border-violet-400/30 bg-gradient-to-br from-slate-900 to-violet-950/50 p-4 shadow-xl sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-xl font-black text-white sm:text-2xl">المراجعة القانونية الشاملة — Claude</div>
            <p className="mt-1 text-sm leading-6 text-slate-300">مراجعة الوقائع والأطراف والتكييف والدفوع والطلبات والمخاطر والشكل، ثم تقديم نسخة منقحة وسجل يشرح كل تعديل.</p>
          </div>
          <span className="rounded-full border border-violet-300/40 bg-violet-900/60 px-3 py-1 text-xs font-bold text-violet-100">مسار مستقل عن Gemini</span>
        </div>
        <div className="mt-4 rounded-xl border border-amber-400/30 bg-amber-950/30 p-3 text-xs leading-6 text-amber-100">
          ضابط التحقق: لن يُدرج Claude مادة أو حكمًا جديدًا في النسخة المنقحة ما لم يكن نص المصدر المقدم متاحًا ويمكن مطابقة المرجع به. سيذكر اسم المصدر ومقتطف المطابقة. هذه المطابقة لا تثبت وحدها أصالة المصدر أو سريانه الحالي. المرجع الذي لا يمكن مطابقته سيُذكر باعتباره غير متحقق منه، ولن يُضاف إلى النسخة.
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/80 p-4">
          <h2 className="text-base font-extrabold text-amber-300">بيانات القضية والمستند</h2>
          <div><label className={labelClass}>نوع المستند</label><input className={fieldClass} value={documentType} onChange={(e) => setDocumentType(e.target.value)} placeholder="صحيفة دعوى، مذكرة، استئناف..." /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className={labelClass}>المحكمة</label><input className={fieldClass} value={court} onChange={(e) => setCourt(e.target.value)} placeholder="المحكمة المختصة" /></div>
            <div><label className={labelClass}>رقم القضية</label><input className={fieldClass} value={caseNumber} onChange={(e) => setCaseNumber(e.target.value)} placeholder="رقم القضية وسنتها" /></div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className={labelClass}>اسم الموكل</label><input className={fieldClass} value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder="اسم الموكل" /></div>
            <div><label className={labelClass}>صفة الموكل</label><input className={fieldClass} value={clientRole} onChange={(e) => setClientRole(e.target.value)} placeholder="مدعٍ / مدعى عليه..." /></div>
          </div>
          <div><label className={labelClass}>اسم الخصم</label><input className={fieldClass} value={opponentName} onChange={(e) => setOpponentName(e.target.value)} placeholder="اسم الخصم" /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><label className={labelClass}>عنوان الموكل (اختياري)</label><input className={fieldClass} value={clientAddress} onChange={(e) => setClientAddress(e.target.value)} placeholder="العنوان" /></div>
            <div><label className={labelClass}>هاتف الموكل (اختياري)</label><input className={fieldClass} value={clientPhone} onChange={(e) => setClientPhone(e.target.value)} placeholder="رقم الهاتف" /></div>
            <div><label className={labelClass}>الرقم القومي (اختياري)</label><input className={fieldClass} value={nationalId} onChange={(e) => setNationalId(e.target.value)} placeholder="الرقم القومي" /></div>
            <div><label className={labelClass}>البريد الإلكتروني (اختياري)</label><input className={fieldClass} value={email} onChange={(e) => setEmail(e.target.value)} placeholder="البريد الإلكتروني" /></div>
          </div>
          <div><label className={labelClass}>الوقائع الإضافية أو بيانات الملف</label><textarea className={fieldClass + ' min-h-24'} value={facts} onChange={(e) => setFacts(e.target.value)} placeholder="أدخل الوقائع أو البيانات التي تريد أن يراعيها في المراجعة..." /></div>
          <div><label className={labelClass}>الدفوع</label><textarea className={fieldClass + ' min-h-24'} value={defenses} onChange={(e) => setDefenses(e.target.value)} placeholder="الدفوع المقدمة أو المعتمدة..." /></div>
          <div><label className={labelClass}>الطلبات</label><textarea className={fieldClass + ' min-h-20'} value={requests} onChange={(e) => setRequests(e.target.value)} placeholder="طلبات المحامي..." /></div>
        </section>

        <section className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/80 p-4">
          <h2 className="text-base font-extrabold text-amber-300">المستند والمراجع القانونية</h2>
          <div><label className={labelClass}>نص المستند المراد مراجعته *</label><textarea className={fieldClass + ' min-h-[300px] leading-7'} value={documentText} onChange={(e) => setDocumentText(e.target.value)} placeholder="الصق هنا المستند الكامل، أو اختر نتيجة صياغة محفوظة من ملف القضية ثم انسخها هنا..." /></div>
          <div><label className={labelClass}>نصوص المواد والأحكام ومصادرها للتحقق (اختياري)</label><textarea className={fieldClass + ' min-h-28 leading-6'} value={legalSources} onChange={(e) => setLegalSources(e.target.value)} placeholder="ألصق نص المادة أو الحكم، واسم كل مصدر ومقتطفه. رابط فقط لا يكفي؛ والمطابقة لا تثبت وحدها أصالة المصدر أو سريانه الحالي." /></div>
          <div><label className={labelClass}>تعليمات خاصة للمراجعة</label><textarea className={fieldClass + ' min-h-20'} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="أي ضوابط أو نقاط تريد التركيز عليها..." /></div>
          <button type="button" disabled={busy || !documentText.trim()} onClick={handleReview} className="w-full rounded-xl border border-violet-300/40 bg-violet-700 px-4 py-3 text-sm font-black text-white shadow-lg transition hover:bg-violet-600 disabled:cursor-not-allowed disabled:opacity-50">
            {busy ? 'جارٍ إجراء المراجعة الشاملة عبر Claude...' : 'ابدأ المراجعة القانونية الشاملة'}
          </button>
          {error && <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/50 p-3 text-sm text-rose-200">{error}</div>}
          <p className="text-[11px] leading-5 text-slate-400">تُحفظ المراجعات محليًا على هذا الجهاز. حجب البيانات آلي وقد لا يكتشف كل الأسماء الواردة داخل النصوص الحرة؛ راجع إشعار الخصوصية قبل الاعتماد.</p>
        </section>
      </div>

      {output && (
        <section className="space-y-3 rounded-2xl border border-emerald-400/30 bg-slate-900/90 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-black text-emerald-300">نتيجة المراجعة</h2>
            <span className="text-xs text-slate-400">{output.model}</span>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg bg-black/30 p-3"><div className="text-[11px] text-slate-400">Tokens المدخلة الفعلية</div><div className="mt-1 text-lg font-black text-white">{(output.usage?.inputTokens || 0).toLocaleString('en-US')}</div></div>
            <div className="rounded-lg bg-black/30 p-3"><div className="text-[11px] text-slate-400">Tokens الناتجة</div><div className="mt-1 text-lg font-black text-white">{(output.usage?.outputTokens || 0).toLocaleString('en-US')}</div></div>
            <div className="rounded-lg bg-black/30 p-3"><div className="text-[11px] text-slate-400">حجم طلب API الفعلي</div><div className="mt-1 text-lg font-black text-white">{((output.requestBytes || 0) / 1024).toFixed(1)} KB</div></div>
            <div className="rounded-lg bg-black/30 p-3"><div className="text-[11px] text-slate-400">أحرف مدخلات المراجعة</div><div className="mt-1 text-lg font-black text-white">{(output.requestChars || 0).toLocaleString('en-US')}</div></div>
          </div>
          {structuredOutput ? (
            <>
              <details open className="rounded-xl border border-white/10 bg-black/20 p-3">
                <summary className="cursor-pointer font-bold text-amber-200">تقرير المراجعة القانونية الشاملة</summary>
                <div className="mt-3 whitespace-pre-wrap break-words text-sm leading-7 text-slate-100">{report || 'لم يتمكن النظام من فصل التقرير بعلاماته؛ راجع النص الكامل أدناه.'}</div>
              </details>
              <details open className="rounded-xl border border-white/10 bg-black/20 p-3">
                <summary className="cursor-pointer font-bold text-sky-200">سجل التعديلات: ماذا تغير ولماذا؟</summary>
                <div className="mt-3 whitespace-pre-wrap break-words text-sm leading-7 text-slate-100">{changeLog || 'لا يوجد سجل تعديلات منفصل.'}</div>
              </details>
              <details open className="rounded-xl border border-emerald-400/30 bg-emerald-950/20 p-3">
                <summary className="cursor-pointer font-bold text-emerald-200">النسخة القانونية المنقحة</summary>
                <div className="mt-3 whitespace-pre-wrap break-words text-sm leading-7 text-slate-100">{revisedDocument || 'لم يتم فصل النسخة المنقحة؛ راجع النص الكامل أدناه.'}</div>
                {revisedDocument && <button type="button" onClick={() => setDocumentText(revisedDocument)} className="mt-3 rounded-lg border border-emerald-400/40 bg-emerald-800 px-4 py-2 text-xs font-bold text-white">اعتمادها في حقل المستند للمراجعة أو التعديل</button>}
              </details>
            </>
          ) : (
            <div className="whitespace-pre-wrap break-words rounded-xl bg-black/20 p-3 text-sm leading-7 text-slate-100">{output.result}</div>
          )}
        </section>
      )}

      {savedReviews.length > 0 && (
        <section className="rounded-2xl border border-white/10 bg-slate-900/70 p-4">
          <h2 className="mb-2 text-sm font-extrabold text-slate-200">مراجعات محفوظة على هذا الجهاز ({savedReviews.length})</h2>
          <div className="space-y-2">
            {savedReviews.slice(0, 5).map((item) => (
              <button key={item.id} type="button" onClick={() => { setDocumentText(item.input.documentText || ''); setOutput({ result: item.result, model: item.model || 'Claude', usage: item.usage || { inputTokens: 0, outputTokens: 0 }, requestBytes: item.requestBytes || 0, requestChars: item.requestChars || 0 }); }} className="flex w-full flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-right text-xs text-slate-300 hover:border-amber-400/40">
                <span className="truncate">{item.input.documentText?.slice(0, 90) || 'مراجعة قانونية'}</span><span>{new Date(item.createdAt).toLocaleString('ar-EG')}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
