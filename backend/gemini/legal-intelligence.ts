import { buildFactCompletenessLedger, formatFactCompletenessLedger } from './legal-facts-completeness.ts';

export type LegalIntelligenceSource = {
  label: string;
  text: string;
  role?: 'case' | 'style' | 'instructions' | 'opponent' | 'draft' | 'analysis' | 'other';
};

const ROLE_LABELS: Record<NonNullable<LegalIntelligenceSource['role']>, string> = {
  case: 'وقائع القضية الحالية',
  style: 'بصمة الأسلوب والبنية فقط',
  instructions: 'تعليمات المحامي',
  opponent: 'مستند الخصم',
  draft: 'المسودة الحالية',
  analysis: 'تحليل سابق مولد — مرجع للمراجعة وليس دليلاً أصلياً',
  other: 'مصدر إضافي',
};

/**
 * Builds a lossless, source-indexed dossier and a compact deterministic
 * completeness checklist without making additional Gemini calls.
 * Original source text is always retained verbatim below the checklist.
 */
export async function prepareLegalIntelligenceReport(
  task: string,
  sources: LegalIntelligenceSource[],
): Promise<string> {
  const validSources = (Array.isArray(sources) ? sources : []).filter(
    (source) => typeof source?.text === 'string' && source.text.trim().length > 0,
  );

  if (!validSources.length) return '';

  const sections = validSources.map((source, index) => {
    const role = source.role ? ROLE_LABELS[source.role] : 'مصدر غير محدد النوع';
    const label = (source.label || `المصدر ${index + 1}`).replace(/[\r\n]+/g, ' ').trim();
    return [
      `[المصدر ${index + 1}: ${label}]`,
      `[التصنيف: ${role}]`,
      '[النص الأصلي الكامل — محفوظ دون قص أو إعادة صياغة]',
      source.text,
      `[نهاية المصدر ${index + 1}]`,
    ].join('\n');
  });

  // Exclude style templates and pure instructions: they must never be treated
  // as evidence or as facts belonging to the active case.
  const factSources = validSources.filter((source) => {
    if (source.role === 'style' || source.role === 'instructions' || source.role === 'analysis') return false;
    return !/(?:خزانة المحامي|بصمة أسلوب|تعليمات المحامي)/u.test(String(source.label || ''));
  }).map((source, index) => ({
    label: source.label || `مصدر الوقائع ${index + 1}`,
    text: source.text,
  }));
  const factLedger = formatFactCompletenessLedger(buildFactCompletenessLedger(factSources));

  return [
    '[ملف السياق القانوني المنظم]',
    `[المهمة: ${task.replace(/[\r\n]+/g, ' ').trim()}]`,
    '[ملاحظة: هذا الملف فهرسة وتجميع أمين للنصوص الأصلية وليس ملخصاً أو تحليلاً مولداً. لا يجوز اعتبار أي معلومة غير واردة في المصادر حقيقة.]',
    '[ضوابط الاستخدام: وقائع القضية الحالية وتعليمات المحامي ومستندات الخصم والمسودة مصادر منفصلة. مصدر الأسلوب/الخزانة للاستفادة من البنية والصياغة فقط، ولا تُنقل منه وقائع أو أسماء أو أرقام قضية نموذجية.]',
    '[قاعدة حجية المصدر: تصنيف المصدر يحدد صاحب القول وطبيعته ولا يثبت صحة مضمونه بذاته. ادعاء الخصم يظل ادعاءً منسوباً إليه، وموقف المحامي أو التحليل السابق ليس دليلاً، ومحتوى المستند يثبت ما ورد فيه فقط بالقدر الذي تسمح به طبيعته وحجيته. لا ترفع أي معلومة من ادعاء أو تحليل إلى مرتبة الإقرار أو الواقعة الثابتة دون سند صريح من المصدر الأصلي.]',
    factLedger,
    '[المصادر الأصلية الكاملة — المرجع الحاكم عند التعارض مع سجل المؤشرات الآلي]',
    ...sections,
  ].join('\n\n');
}
