export type FactLedgerSource = { label: string; text: string };
export type FactLedgerItem = { source: string; kind: 'date' | 'amount' | 'identifier' | 'party'; value: string };
export type FactCompletenessAudit = {
  checked: number;
  found: number;
  missing: FactLedgerItem[];
  coveragePercent: number;
};

function normalizeArabic(value: string): string {
  return String(value || '')
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/**
 * Deterministic, source-preserving fact anchors. This is an audit aid, not an
 * Arabic named-entity recognizer and not a substitute for reading the source.
 */
export function buildFactCompletenessLedger(sources: FactLedgerSource[]): FactLedgerItem[] {
  const items: FactLedgerItem[] = [];
  for (const source of Array.isArray(sources) ? sources : []) {
    if (typeof source?.text !== 'string' || !source.text.trim()) continue;
    const label = String(source.label || 'مصدر غير محدد').replace(/[\r\n]+/g, ' ').trim();
    const text = source.text;
    const dates = unique(text.match(/(?:[0-3]?[0-9٠-٩]\s*[\/.-]\s*[01]?[0-9٠-٩]\s*[\/.-]\s*(?:19|20)?[0-9٠-٩]{2}|(?:19|20)[0-9٠-٩]{2})/gu) || []);
    const amounts = unique(text.match(/[0-9٠-٩][0-9٠-٩,،.]*\s*(?:جنيه(?:اً|ا)?|ج\.م|ج م|مليم|قرش|٪|%|يوم(?:اً|ا)?|شهر(?:اً|ا)?|سنة)(?=$|[\s،,.;:!?)}\]])/giu) || []);
    const identifiers = unique(text.match(/(?:قضية|دعوى|طعن|حكم|استئناف|جنحة|جناية|محضر|عقد|إنذار|مادة)\s*(?:رقم)?\s*[#№]?\s*[\d٠-٩][\d٠-٩\/-]*/giu) || []);
    const partyPattern = /(?:المدعى\s+عليها|المدعى\s+عليه|المدعية|المدعي|السيد|السيدة|المهندس|المهندسة|الأستاذة|الأستاذ|شركة|مؤسسة|بنك|الموكل|الخصم)\s*[\/\-:]?\s*([\u0600-\u06FF]+(?:\s+[\u0600-\u06FF]+){0,3})/gu;
    const parties = unique([...text.matchAll(partyPattern)].map((match) => match[1] || '').filter((value) => !/^(?:في|عن|بشأن|بصفته|بصفتها|المحامي|المحامية|الدعوى|القضية)$/u.test(value.trim())));

    for (const value of dates) items.push({ source: label, kind: 'date', value });
    for (const value of amounts) items.push({ source: label, kind: 'amount', value });
    for (const value of identifiers) items.push({ source: label, kind: 'identifier', value });
    for (const value of parties) items.push({ source: label, kind: 'party', value });
  }
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = [item.source, item.kind, normalizeArabic(item.value)].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Compare exact normalized anchors with the generated text; misses require human review. */
export function auditFactCompleteness(
  sources: FactLedgerSource[],
  generatedText: string,
): FactCompletenessAudit {
  const ledger = buildFactCompletenessLedger(sources);
  const output = normalizeArabic(generatedText);
  const missing = ledger.filter((item) => !output.includes(normalizeArabic(item.value)));
  const found = ledger.length - missing.length;
  return {
    checked: ledger.length,
    found,
    missing,
    coveragePercent: ledger.length ? Math.round((found / ledger.length) * 100) : 100,
  };
}

/** Compact prompt checklist; never replaces or truncates the original source text. */
export function formatFactCompletenessLedger(items: FactLedgerItem[]): string {
  if (!items.length) return '[سجل الوقائع الآلي: لم تُستخرج مؤشرات رقمية/اسمية قابلة للفهرسة؛ راجع النصوص الأصلية كاملة.]';
  const grouped = new Map<string, FactLedgerItem[]>();
  for (const item of items) grouped.set(item.source, [...(grouped.get(item.source) || []), item]);
  const sections = [...grouped.entries()].map(([source, entries]) => {
    const byKind = (kind: FactLedgerItem['kind']) => entries.filter((item) => item.kind === kind).map((item) => item.value);
    return [
      `[المصدر: ${source}]`,
      byKind('party').length ? `الأطراف/الأسماء المحتملة: ${byKind('party').join('؛ ')}` : '',
      byKind('date').length ? `التواريخ: ${byKind('date').join('؛ ')}` : '',
      byKind('amount').length ? `المبالغ/المقادير: ${byKind('amount').join('؛ ')}` : '',
      byKind('identifier').length ? `أرقام القضايا/المستندات/المواد: ${byKind('identifier').join('؛ ')}` : '',
    ].filter(Boolean).join('\n');
  });
  return [
    '[سجل تحقق اكتمال الوقائع — مؤشرات آلية مستخرجة من النصوص الأصلية]',
    '[هذا السجل مساعد للمراجعة وليس استخراجاً دلالياً كاملاً. لا تعتبره بديلاً عن النصوص الأصلية ولا تحذف أي واقعة لم تظهر فيه.]',
    ...sections,
    '[تعليمات إلزامية: طابق كل اسم وتاريخ ومبلغ ورقم مع النص الأصلي، وأدرج كل واقعة مؤثرة في موضعها المناسب. لا تسقط أو تغيّر أي مؤشر، وإذا تعذر إدراجه فاذكر سبب عدم صلته أو أنه يحتاج تحققاً.]',
  ].join('\n\n');
}
