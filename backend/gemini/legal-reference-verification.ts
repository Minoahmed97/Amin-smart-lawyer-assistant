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

const UNVERIFIED_REFERENCE_LABEL = 'المرجع القانوني المحدد (حُذف لعدم توافر سند رسمي قابل للتحقق)';

export type LegalGroundingEvidence = { text: string; urls: string[] };

const TRUSTED_EGYPTIAN_LEGAL_HOSTS = new Set(['elpai.idsc.gov.eg']);

function isTrustedOfficialLegalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && TRUSTED_EGYPTIAN_LEGAL_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Capture Gemini Google Search grounding only when a support segment links to a known official Egyptian legal portal. */
export function collectLegalGroundingEvidence(
  payload: any,
  evidence: LegalGroundingEvidence[],
): void {
  const candidates = Array.isArray(payload?.candidates) ? payload.candidates : [];
  for (const candidate of candidates) {
    const metadata = candidate?.groundingMetadata;
    const chunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];
    const supports = Array.isArray(metadata?.groundingSupports) ? metadata.groundingSupports : [];
    for (const support of supports) {
      const text = typeof support?.segment?.text === 'string' ? support.segment.text : '';
      const indices = Array.isArray(support?.groundingChunkIndices) ? support.groundingChunkIndices : [];
      const urls = indices
        .map((index: number) => chunks[index]?.web?.uri)
        .filter((url: unknown): url is string => typeof url === 'string' && isTrustedOfficialLegalUrl(url));
      if (text.trim() && urls.length) evidence.push({ text, urls });
    }
  }
}

/**
 * Strip explicit legal-reference identifiers invented by the model and not
 * present in the source material supplied for this task. The legal proposition
 * around the citation remains, without a fabricated article/case number.
 */
export function sanitizeUnverifiedLegalReferences(
  generatedText: string,
  suppliedSourceText: string,
  groundingEvidence: LegalGroundingEvidence[] = [],
): string {
  if (!generatedText || typeof generatedText !== 'string') return generatedText || '';
  const normalizedSource = normalizeForReferenceMatch(suppliedSourceText || '');
  let screened = generatedText;

  for (const pattern of LEGAL_REFERENCE_PATTERNS) {
    screened = screened.replace(pattern, (reference) => {
      const normalizedReference = normalizeForReferenceMatch(reference);
      const supportedByOfficialPortal = groundingEvidence.some((item) =>
        normalizeForReferenceMatch(item.text).includes(normalizedReference) &&
        item.urls.some(isTrustedOfficialLegalUrl)
      );
      return normalizedReference && (normalizedSource.includes(normalizedReference) || supportedByOfficialPortal)
        ? reference
        : UNVERIFIED_REFERENCE_LABEL;
    });
  }

  return screened;
}
