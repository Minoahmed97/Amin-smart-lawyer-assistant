import React from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, ShieldAlert } from 'lucide-react';

type Result = {
  law: string;
  article: string;
  status: 'verified' | 'mismatch' | 'unverified';
  citedTexts?: string[];
  sourceText?: string;
  sourceUrl?: string;
  sourceLabel?: string;
  reason?: string;
};

export const STATUTE_REPORT_OPEN = '[[AMIN_STATUTE_VERIFICATION_REPORT]]';
export const STATUTE_REPORT_CLOSE = '[[/AMIN_STATUTE_VERIFICATION_REPORT]]';

export function splitStatuteVerificationReport(value: string): { document: string; report: string } {
  const start = value.indexOf(STATUTE_REPORT_OPEN);
  const end = value.indexOf(STATUTE_REPORT_CLOSE, start + STATUTE_REPORT_OPEN.length);
  if (start < 0 || end < 0) return { document: value, report: '' };
  return {
    document: value.slice(0, start).trimEnd(),
    report: value.slice(start + STATUTE_REPORT_OPEN.length, end),
  };
}

export const LegalStatuteVerificationReport: React.FC<{ raw?: string }> = ({ raw = '' }) => {
  if (!raw) return null;
  let results: Result[] = [];
  let reportError = '';
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || !Array.isArray(parsed.results)) return null;
    results = parsed.results;
    reportError = String(parsed.error || '');
  } catch {
    return null;
  }
  if (!results.length && !reportError) return null;

  const label = (status: Result['status']) => status === 'verified'
    ? 'تم التحقق من النص'
    : status === 'mismatch' ? 'النص غير مطابق' : 'لم يتم التحقق';
  const style = (status: Result['status']) => status === 'verified'
    ? 'border-emerald-500/40 bg-emerald-950/20 text-emerald-300'
    : status === 'mismatch' ? 'border-rose-500/40 bg-rose-950/20 text-rose-300'
      : 'border-amber-500/40 bg-amber-950/20 text-amber-200';

  return (
    <section className="mt-4 rounded-xl border border-slate-700 bg-slate-950/80 p-4 text-right" dir="rtl">
      <div className="mb-3 flex items-center gap-2 text-sm font-bold text-amber-300">
        <ShieldAlert className="h-4 w-4" />
        تقرير التحقق من نصوص مواد القوانين
      </div>
      <p className="mb-3 text-xs leading-6 text-slate-400">
        يراجع التقرير مطابقة الاقتباس النصي للمادة في مصدر قانوني قابل للوصول. ولا يثبت صحة التفسير القانوني أو انطباق المادة على النزاع.
      </p>
      {reportError && <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-950/20 p-3 text-xs leading-6 text-amber-200">{reportError}</div>}
      <div className="space-y-3">
        {results.map((item, index) => (
          <article key={`${item.law}-${item.article}-${index}`} className="rounded-lg border border-slate-700 bg-slate-900 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <strong className="text-sm text-slate-100">المادة {item.article} — {item.law}</strong>
              <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11px] font-bold ${style(item.status)}`}>
                {item.status === 'verified' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertCircle className="h-3.5 w-3.5" />}
                {label(item.status)}
              </span>
            </div>
            <p className="mb-2 text-xs leading-6 text-slate-300">{item.reason}</p>
            {(item.citedTexts || []).map((quote, quoteIndex) => (
              <div key={quoteIndex} className="mb-2 rounded bg-slate-950 p-2 text-xs leading-6 text-slate-300">
                <div className="mb-1 font-bold text-slate-400">النص الوارد في المستند</div>
                {quote}
              </div>
            ))}
            {item.sourceText && (
              <div className="mb-2 rounded bg-slate-950 p-2 text-xs leading-6 text-slate-300">
                <div className="mb-1 font-bold text-slate-400">النص المستخرج من المصدر</div>
                {item.sourceText}
              </div>
            )}
            {item.sourceUrl && (
              <a href={item.sourceUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-sky-300 underline">
                {item.sourceLabel || 'فتح مصدر النص القانوني'}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </article>
        ))}
      </div>
    </section>
  );
};
