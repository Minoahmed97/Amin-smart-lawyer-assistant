/**
 * Extract only the lawyer's writing-style profile from a full vault reference.
 * The actual template text is deliberately excluded from deconstruction and
 * first-pass drafting; it is reserved for the final reconciliation stage.
 */
export function extractLawyerStyleOnlyContext(value: unknown, maxChars = 12000): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';

  const profileMarker = '[ملامح الأسلوب والبناء المستخلصة من النموذج]';
  const profileStart = raw.indexOf(profileMarker);
  if (profileStart >= 0) {
    const possibleEnds = [
      raw.indexOf('[النموذج المرجعي المختار', profileStart + profileMarker.length),
      raw.indexOf('[AMIN_VAULT_TEMPLATE_BEGIN]', profileStart + profileMarker.length),
    ].filter((index) => index >= 0);
    const profileEnd = possibleEnds.length ? Math.min(...possibleEnds) : raw.length;
    const metadata = raw.slice(0, profileStart).split(/\\r?\\n/)
      .map((line) => line.trim())
      .filter((line) => /^(?:نوع المستند المطلوب:|الفرع القانوني الأقرب:|المحكمة أو الجهة:|حالة المطابقة:)/.test(line))
      .join('\\n');
    const profile = raw.slice(profileStart, profileEnd).trim();
    const result = [
      '[بصمة أسلوب المحامي — استخدام أسلوبي فقط]',
      metadata,
      profile,
      '[حدود المرجع] هذا السياق يحدد أسلوب الكتابة فقط. لا يحتوي على نموذج واجب النسخ، ولا يمثل مصدراً لوقائع القضية أو أسمائها أو تواريخها أو طلباتها.',
    ].filter(Boolean).join('\n\n');
    return result.slice(0, maxChars);
  }

  // Older vault entries may already carry a style-only profile.
  const styleOnlyStart = raw.indexOf('[بصمة أسلوب المحامي — استخدام أسلوبي فقط]');
  if (styleOnlyStart >= 0) {
    const candidate = raw.slice(styleOnlyStart);
    const templateStart = candidate.indexOf('[AMIN_VAULT_TEMPLATE_BEGIN]');
    const modelStart = candidate.indexOf('[النموذج المرجعي المختار');
    const ends = [templateStart, modelStart].filter((index) => index >= 0);
    return (ends.length ? candidate.slice(0, Math.min(...ends)) : candidate).slice(0, maxChars);
  }

  // Never pass a raw legal template as a substitute for a style profile.
  return '';
}
