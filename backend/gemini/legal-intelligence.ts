export type LegalIntelligenceSource = {
  label: string;
  text: string;
  role?: 'case' | 'style' | 'instructions' | 'opponent' | 'draft' | 'other';
};

const ROLE_LABELS: Record<NonNullable<LegalIntelligenceSource['role']>, string> = {
  case: 'وقائع القضية الحالية',
  style: 'بصمة الأسلوب والبنية فقط',
  instructions: 'تعليمات المحامي',
  opponent: 'مستند الخصم',
  draft: 'المسودة الحالية',
  other: 'مصدر إضافي',
};

/**
 * Builds a lossless, source-indexed dossier without making any Gemini calls.
 *
 * The previous implementation called Gemini once for every 18k-character chunk
 * and then repeatedly called Gemini to merge those reports. That multiplied
 * daily Free-tier request consumption before the actual legal task started.
 *
 * This function deliberately preserves each source verbatim. Semantic analysis
 * remains in the task's existing Gemini generation call, while this layer only
 * organizes the full input and keeps source boundaries/roles explicit.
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

  return [
    '[ملف السياق القانوني المنظم]',
    `[المهمة: ${task.replace(/[\r\n]+/g, ' ').trim()}]`,
    '[ملاحظة: هذا الملف فهرسة وتجميع أمين للنصوص الأصلية وليس ملخصاً أو تحليلاً مولداً. لا يجوز اعتبار أي معلومة غير واردة في المصادر حقيقة.]',
    '[ضوابط الاستخدام: وقائع القضية الحالية وتعليمات المحامي ومستندات الخصم والمسودة مصادر منفصلة. مصدر الأسلوب/الخزانة للاستفادة من البنية والصياغة فقط، ولا تُنقل منه وقائع أو أسماء أو أرقام قضية نموذجية.]',
    ...sections,
  ].join('\n\n');
}
