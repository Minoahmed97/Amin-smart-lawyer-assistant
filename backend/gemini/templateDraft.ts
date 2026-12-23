import { executeWithKeyRotation, GEMINI_MODELS } from '../keyRotation.ts';

type TemplateReplacement = { old: string; value: string };
export type TemplateChange = { n: number; replacements: TemplateReplacement[] };

const MAX_TEMPLATE_CHARS = 32_000;
const MAX_CASE_DATA_CHARS = 16_000;
const MAX_CHANGES = 80;
const MAX_REPLACEMENTS_PER_PARAGRAPH = 8;

function fail(message: string): never {
  const error: any = new Error(message);
  error.statusCode = 422;
  throw error;
}

/**
 * لا يسمح هذا المسار بإضافة/حذف/إعادة كتابة فقرة.
 * كل تعديل عبارة عن استبدال حرفي لقيمة محددة داخل فقرتها الأصلية.
 */
export function applyTemplateChanges(template: string, changes: TemplateChange[], caseData: string) {
  const source = String(template).replace(/\r\n?/g, '\n');
  if (!source.trim() || source.length > MAX_TEMPLATE_CHARS) fail('النموذج فارغ أو يتجاوز الحد الآمن للمعالجة.');
  if (!Array.isArray(changes) || changes.length > MAX_CHANGES) fail('تعديلات النموذج غير صالحة أو تجاوزت الحد المسموح.');

  const lines = source.split('\n');
  const paragraphIndexes: number[] = [];
  lines.forEach((line, index) => { if (line.trim()) paragraphIndexes.push(index); });
  const byNumber = new Map<number, TemplateChange>();
  for (const raw of changes) {
    if (!raw || !Number.isInteger(raw.n) || raw.n < 1 || raw.n > paragraphIndexes.length) {
      fail('رفضت تعديلات النموذج: رقم فقرة غير صالح.');
    }
    if (byNumber.has(raw.n)) fail('رفضت تعديلات النموذج: تكرار رقم الفقرة.');
    if (!Array.isArray(raw.replacements) || !raw.replacements.length || raw.replacements.length > MAX_REPLACEMENTS_PER_PARAGRAPH) {
      fail('رفضت تعديلات النموذج: صيغة الاستبدالات غير صالحة.');
    }
    const seen = new Set<string>();
    for (const replacement of raw.replacements) {
      if (!replacement || typeof replacement.old !== 'string' || typeof replacement.value !== 'string') fail('رفضت تعديلات النموذج: استبدال غير صالح.');
      const oldValue = replacement.old;
      const newValue = replacement.value;
      if (oldValue.trim().length < 2 || oldValue.length > 100 || oldValue.includes('\n') ||
          oldValue.trim().split(/\s+/).length > 8 || newValue.length > 160 || /[\r\n]/.test(newValue)) {
        fail('رفضت تعديلات النموذج: محاولة تغيير نص أوسع من إحلال بيانات محددة.');
      }
      if (seen.has(oldValue)) fail('رفضت تعديلات النموذج: تكرار قيمة الاستبدال.');
      seen.add(oldValue);
      if (newValue !== '........' && !caseData.includes(newValue)) {
        fail('رفضت تعديلات النموذج: القيمة الجديدة غير موجودة في بيانات القضية المرسلة.');
      }
    }
    byNumber.set(raw.n, raw);
  }

  let touched = 0;
  for (const [number, change] of byNumber) {
    const index = paragraphIndexes[number - 1];
    let paragraph = lines[index];
    for (const replacement of change.replacements) {
      const first = paragraph.indexOf(replacement.old);
      if (first < 0 || paragraph.indexOf(replacement.old, first + replacement.old.length) >= 0) {
        fail(`رفضت تعديلات النموذج: تعذر تحديد القيمة الأصلية بشكل فريد في الفقرة رقم ${number}.`);
      }
      paragraph = paragraph.slice(0, first) + replacement.value + paragraph.slice(first + replacement.old.length);
    }
    if (paragraph !== lines[index]) {
      lines[index] = paragraph;
      touched += 1;
    }
  }

  return { document: lines.join('\n'), touched, total: paragraphIndexes.length };
}

export async function draftFromTemplate(template: string, caseData: string, deadlineAt: number): Promise<string> {
  const source = String(template).replace(/\r\n?/g, '\n');
  const compactCaseData = String(caseData || '').trim();
  if (!source.trim() || source.length > MAX_TEMPLATE_CHARS) fail('حجم النموذج غير مناسب للمعالجة الآمنة.');
  if (!compactCaseData || compactCaseData.length > MAX_CASE_DATA_CHARS) {
    fail('بيانات القضية طويلة أكثر من الحد الآمن لمسار تعديل النموذج. اختصر الوقائع أو تقرير التفنيد ثم أعد المحاولة.');
  }

  let n = 0;
  const numbered = source.split('\n').filter((line) => line.trim()).map((line) => `[${++n}] ${line}`).join('\n');
  const prompt = `مهمة إحلال بيانات داخل نموذج Word قائم. لا تكتب المستند ولا تعِد صياغة أي فقرة.

أعد JSON فقط: {"changes":[{"n":2,"replacements":[{"old":"القيمة القديمة","value":"القيمة الجديدة"}]}]}

قواعد صارمة:
- أرسل الفقرات التي تحتاج إحلالاً فقط؛ واترك غير المتغيرة دون ذكر.
- كل تعديل استبدال حرفي لقيمة قديمة قصيرة ومحددة داخل الفقرة نفسها، وليس نص فقرة جديداً.
- لا تضف أو تحذف أو تعيد صياغة أو تختصر أو تصحح أي كلمة أو فقرة.
- لا تستخدم مفردات أو بيانات جديدة إلا إذا وردت حرفياً في بيانات القضية. عند غياب قيمة لازمة استخدم "........".
- لا تغيّر علامات الترقيم أو ترتيب الكلمات أو المسافات خارج موضع الاستبدال.
- إذا لم تستطع تحديد إحلال آمن، أعد changes فارغة.
- لا تُرجع مفاتيح غير n و replacements، ولا markdown أو شرحاً.

[فقرات النموذج المرقمة]
${numbered}

[بيانات القضية الحالية]
${compactCaseData}`;

  const changes = await executeWithKeyRotation(async (ai, _key, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { temperature: 0, maxOutputTokens: 8192, responseMimeType: 'application/json' },
    });
    const raw = String(response.text || '').trim().replace(/^\`\`\`(?:json)?\s*|\s*\`\`\`$/g, '');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.changes)) fail('لم يُرجع Gemini قائمة تعديلات صالحة على النموذج.');
    return parsed.changes as TemplateChange[];
  }, GEMINI_MODELS, undefined, false, { draftingMode: true, deadlineAt });

  const result = applyTemplateChanges(source, changes, compactCaseData);
  return `[[AMIN_STRATEGY]]
تم إحلال البيانات في ${result.touched} من ${result.total} فقرة. لم يُسمح بإضافة أو حذف أو إعادة صياغة الفقرات.
[[/AMIN_STRATEGY]]
[[AMIN_DOCUMENT]]
${result.document}
[[/AMIN_DOCUMENT]]`;
}
