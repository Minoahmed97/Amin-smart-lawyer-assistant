/**
 * Conservative legal-citation screening.
 *
 * A citation is retained only when the same citation identifier is present in
 * the caller-supplied source context. This is provenance screening, not a
 * substitute for checking the current official gazette or the full judgment.
 * References that cannot be tied to supplied source material are generalized
 * instead of being presented as verified law.
 */
function normalizeForReferenceMatch(value: string): string {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const LEGAL_REFERENCE_PATTERNS = [
  /(?:المادة|المواد)\s*(?:رقم\s*)?\(?\s*[0-9٠-٩]+\s*\)?(?:\s*(?:مكرر(?:ة)?|فقرة\s*[0-9٠-٩]+))?(?:\s*(?:من|بموجب)\s*(?:القانون|قانون)\s*(?:رقم\s*)?[0-9٠-٩]+(?:\s*لسنة\s*[0-9٠-٩]+)?(?:\s*(?:وتعديلاته|المعدل))?)?/giu,
  /(?:القانون|قانون)\s*(?:رقم\s*)?[0-9٠-٩]+\s*لسنة\s*[0-9٠-٩]+/giu,
  /(?:الطعن|الطعون)\s*(?:رقم\s*)?[0-9٠-٩]+\s*لسنة\s*[0-9٠-٩]+/giu,
  /(?:الدعوى|القضية)\s*(?:رقم\s*)?[0-9٠-٩]+\s*لسنة\s*[0-9٠-٩]+/giu,
  /(?:حكم|أحكام)\s+(?:محكمة\s+)?(?:النقض|الإدارية\s+العليا|الدستورية\s+العليا)\s*(?:الصادر\s+في\s+جلسة\s*)?(?:\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4})?/giu,
];

const UNVERIFIED_REFERENCE_LABEL = 'المرجع القانوني المحدد (يتطلب التحقق من مصدره الرسمي)';

/**
 * Strip explicit legal-reference identifiers invented by the model and not
 * present in the source material supplied for this task. The legal proposition
 * around the citation remains, without a fabricated article/case number.
 */
export function sanitizeUnverifiedLegalReferences(
  generatedText: string,
  suppliedSourceText: string,
): string {
  if (!generatedText || typeof generatedText !== 'string') return generatedText || '';
  const normalizedSource = normalizeForReferenceMatch(suppliedSourceText || '');
  let screened = generatedText;

  for (const pattern of LEGAL_REFERENCE_PATTERNS) {
    screened = screened.replace(pattern, (reference) => {
      const normalizedReference = normalizeForReferenceMatch(reference);
      return normalizedReference && normalizedSource.includes(normalizedReference)
        ? reference
        : UNVERIFIED_REFERENCE_LABEL;
    });
  }

  return screened;
}
