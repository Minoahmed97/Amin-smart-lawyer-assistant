import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import { auditLegalFactsCompleteness, type LegalFactsAuditResult } from '../services/aiService.ts';

interface LegalFactsCompletenessReviewProps {
  sources: Array<{ label: string; text: string }>;
  generatedText: string;
  isComplete: boolean;
}

export const LegalFactsCompletenessReview: React.FC<LegalFactsCompletenessReviewProps> = ({
  sources,
  generatedText,
  isComplete,
}) => {
  const [audit, setAudit] = useState<LegalFactsAuditResult | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const payloadKey = JSON.stringify({ sources, generatedText });

  useEffect(() => {
    let active = true;
    if (!isComplete || !generatedText.trim() || !sources.some((source) => source.text.trim())) {
      setAudit(null);
      setError('');
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    setAudit(null);
    setError('');
    void auditLegalFactsCompleteness(sources, generatedText)
      .then((result) => { if (active) setAudit(result); })
      .catch((err: any) => { if (active) setError(err?.message || 'تعذرت مراجعة اكتمال الوقائع.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [payloadKey, isComplete]);

  if (!isComplete || !generatedText.trim()) return null;

  return (
    <section className="mt-4 rounded-xl border border-slate-700 bg-slate-900/70 p-4 text-right" dir="rtl" aria-live="polite">
      <div className="flex items-center gap-2 text-sm font-bold text-white">
        <ShieldCheck className="h-5 w-5 text-emerald-400" />
        <span>مراجعة اكتمال الوقائع</span>
      </div>
      {loading ? (
        <div className="mt-3 flex items-center gap-2 text-xs text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin" />
          جارٍ مطابقة الأسماء والتواريخ والمبالغ وأرقام المستندات...
        </div>
      ) : error ? (
        <p className="mt-3 text-xs text-amber-300">{error}</p>
      ) : audit ? (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-lg bg-slate-800 px-2.5 py-1.5 text-slate-200">مؤشرات تمت مراجعتها: {audit.checked}</span>
            <span className="rounded-lg bg-slate-800 px-2.5 py-1.5 text-emerald-300">مطابقة: {audit.found}</span>
            <span className={`rounded-lg px-2.5 py-1.5 ${audit.missing.length ? 'bg-amber-950 text-amber-300' : 'bg-emerald-950 text-emerald-300'}`}>
              تحتاج مراجعة: {audit.missing.length}
            </span>
          </div>
          {audit.missing.length ? (
            <div className="mt-3 rounded-lg border border-amber-700/50 bg-amber-950/20 p-3">
              <div className="mb-2 flex items-center gap-2 text-xs font-bold text-amber-300">
                <AlertTriangle className="h-4 w-4" />
                مؤشرات لم يظهر لها تطابق حرفي في الناتج
              </div>
              <ul className="max-h-56 space-y-1 overflow-y-auto text-xs text-slate-200">
                {audit.missing.map((item, index) => (
                  <li key={`${item.source}-${item.kind}-${item.value}-${index}`} className="leading-6">
                    <span className="text-slate-400">[{item.source}]</span> {item.value}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="mt-3 flex items-center gap-2 text-xs text-emerald-300">
              <CheckCircle2 className="h-4 w-4" />
              لم تُكتشف مؤشرات مفقودة من الأنواع التي يفحصها المحرك.
            </p>
          )}
          <p className="mt-3 text-[11px] leading-5 text-slate-400">{audit.notice} عدم ظهور المؤشر لا يثبت وحده سقوط الواقعة؛ راجع السياق والمعنى قبل اعتماد النتيجة.</p>
        </>
      ) : null}
    </section>
  );
};
