import { executeWithKeyRotation, GEMINI_MODELS } from '../keyRotation.ts';

/**
 * «عدّل على نموذجي»: الموديل لا يكتب المستند، بل يحدد الفقرات التي تتغير فقط،
 * والكود يطبقها على النموذج. كل فقرة لم يذكرها تبقى حرفياً كما كتبها المحامي.
 */
export type TemplateChange = { n: number; text?: string; delete?: boolean; after?: string[] };

export function applyTemplateChanges(template: string, changes: TemplateChange[]) {
  const lines = String(template).replace(/\r\n?/g, '\n').split('\n');
  const total = lines.filter((line) => line.trim()).length;
  const byNumber = new Map<number, TemplateChange>();
  for (const change of changes) {
    const n = Number(change?.n);
    if (Number.isInteger(n) && n >= 1 && n <= total) byNumber.set(n, { ...byNumber.get(n), ...change });
  }
  const oneLine = (value: unknown) => String(value ?? '').replace(/\s*\n\s*/g, ' ').trim();
  const output: string[] = [];
  let n = 0;
  let touched = 0;
  for (const line of lines) {
    if (!line.trim()) { output.push(line); continue; }
    const change = byNumber.get(++n);
    if (!change) { output.push(line); continue; }
    touched += 1;
    if (!change.delete) output.push(typeof change.text === 'string' && oneLine(change.text) ? oneLine(change.text) : line);
    if (Array.isArray(change.after)) output.push(...change.after.map(oneLine).filter(Boolean));
  }
  return { document: output.join('\n'), touched, total };
}

export async function draftFromTemplate(template: string, caseData: string, deadlineAt: number): Promise<string> {
  let n = 0;
  const numbered = String(template).split('\n').filter((line) => line.trim()).map((line) => `[${++n}] ${line}`).join('\n');
  const prompt = `هذا نموذج المحامي، كل فقرة مسبوقة برقمها. المطلوب تعديله ليناسب القضية الحالية، لا كتابة مستند جديد.

قواعد ملزمة:
1. لا تُرجع أي فقرة لا تحتاج تغييراً.
2. في الفقرة التي تتغير: غيّر فقط الكلمات الخاصة بالقضية (الأسماء، الصفات، الأرقام، التواريخ، المبالغ، المحكمة، الوقائع، الطلبات)، وأبقِ باقي ألفاظ المحامي وترتيبها وعلامات ترقيمها كما هي. لا تحسّن أسلوبه ولا تصححه ولا تعِد صياغته.
3. لا تترك أي اسم أو رقم أو تاريخ أو مبلغ من قضية النموذج. إذا لم تتوفر البيانات في القضية الحالية فاكتب مكانها ........
4. احذف الفقرة فقط إذا كانت خاصة بقضية النموذج ولا مقابل لها. أضف فقرة فقط إذا كانت في القضية واقعة أو دفع أو طلب لا يوجد له موضع، واكتبها بنفس أسلوب المحامي.
5. لا تخترع وقائع أو مواد أو أحكاماً. لا تضف عناوين أو ترقيماً أو علامات markdown.

أرجع JSON فقط بهذا الشكل:
{"changes":[{"n":3,"text":"نص الفقرة 3 بعد التعديل"},{"n":7,"delete":true},{"n":9,"after":["فقرة جديدة بعد 9"]}]}

[نموذج المحامي]
${numbered}

[بيانات القضية الحالية]
${caseData}`;

  const changes = await executeWithKeyRotation(async (ai, _key, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: { temperature: 0, maxOutputTokens: 32768, responseMimeType: 'application/json' },
    });
    const parsed = JSON.parse(String(response.text || '').replace(/^```(?:json)?|```$/g, '').trim());
    if (!Array.isArray(parsed?.changes) || !parsed.changes.length) throw new Error('لم يُرجع النموذج تعديلات صالحة على قالبك.');
    return parsed.changes as TemplateChange[];
  }, GEMINI_MODELS, undefined, false, { draftingMode: true, deadlineAt });

  const result = applyTemplateChanges(template, changes);
  return `[[AMIN_STRATEGY]]
تم التعديل على نموذجك: ${result.touched} من ${result.total} فقرة تغيرت، والباقي كما هو حرفياً. راجع الفقرات المعدلة وأي موضع به ........ قبل الاستخدام.
[[/AMIN_STRATEGY]]
[[AMIN_DOCUMENT]]
${result.document}
[[/AMIN_DOCUMENT]]`;
}
