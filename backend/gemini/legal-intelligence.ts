import { executeWithKeyRotation } from '../keyRotation.ts';

export type LegalIntelligenceSource = {
  label: string;
  text: string;
  role?: 'case' | 'style' | 'instructions' | 'opponent' | 'draft' | 'other';
};

const LEGAL_INTELLIGENCE_SYSTEM = `أنت معاون قانوني مصري متخصص في قراءة المستندات واستخراج ملف فهم قانوني شامل قبل استخدامه في مهمة أخرى. لا تكتب ملخصاً عاماً ولا تختصر لمجرد تقليل الكلمات. أنشئ تقريراً منظماً يحفظ كل معلومة ذات أثر أو احتمال أثر قانوني أو إثباتي أو إجرائي أو زمني أو متعلق بالصياغة.

استخرج بدقة: جميع الأشخاص وصفاتهم وأدوارهم؛ الوقائع والأحداث؛ كل التواريخ والأرقام والمبالغ وأرقام القضايا والعقود والمواد والأحكام كما وردت؛ الطلبات والدفوع والإقرارات والإنكارات؛ الأدلة والمستندات وما يثبت كل منها وما لا يثبت؛ التسلسل الزمني؛ التناقضات والاختلافات؛ الروابط بين المستندات؛ المعلومات الناقصة أو غير الواضحة؛ وأي عبارة أو تفصيل قد يبدو هامشياً لكنه يمكن أن يؤثر في النتيجة.

احفظ التمييز بين قول طرف وحقيقة ثابتة، وبين المستند والاستنتاج المستخلص منه. احتفظ بالمعلومات المتعارضة كما هي واذكر مصدر كل منها، ولا توفق بينها بالتخمين. لا تختلق ولا تصحح ولا تستكمل أي معلومة من معرفتك العامة. انقل الأسماء والتواريخ والأرقام والطلبات والاقتباسات الجوهرية حرفياً قدر الإمكان. إذا تعذر قراءة جزء أو كان مبتوراً، سجله كنقص ولا تخمنه.

احذف فقط التكرار اللفظي والحشو الإنشائي الذي لا يحمل معلومة، دون حذف مضمون أو شرط أو استثناء أو نفي أو تفصيل. اجعل التقرير مفهرساً بعناوين واضحة، واذكر اسم المصدر ومعرّف الجزء المقدم. أخرج التقرير فقط، ولا تعرض سلسلة التفكير الداخلية.`;

const LEGAL_INTELLIGENCE_USER = `أنشئ تقرير الفهم القانوني المنظم للمهمة التالية: {{TASK}}.

المصدر: {{SOURCE}}
الجزء: {{PART}} من {{TOTAL}}

النص الأصلي لهذا الجزء:
{{TEXT}}

لا تلخصه في بضعة أسطر. استخرج تفاصيله القانونية والواقعية كاملة، ورتبها لتكون أساساً موثوقاً للمرحلة التالية. إذا كانت هذه المهمة خاصة ببصمة الخزانة، فاستخرج الأسلوب والبنية والترويسة وطريقة عرض الوقائع والحجج والطلبات فقط، ولا تستخرج أو تعيد استخدام وقائع القضية النموذجية.`;

function splitLosslessly(text: string, maxChars = 18000): string[] {
  if (text.length <= maxChars) return [text];
  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      const windowStart = Math.max(start + Math.floor(maxChars * 0.65), start);
      const newline = text.lastIndexOf('\n', end);
      const paragraph = text.lastIndexOf('\n\n', end);
      const boundary = Math.max(paragraph, newline);
      if (boundary >= windowStart) end = boundary + 1;
    }
    if (end <= start) end = Math.min(start + maxChars, text.length);
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

async function createReportPart(task: string, source: string, part: number, total: number, text: string): Promise<string> {
  const roleInstruction = source.toLowerCase().includes('خزانة') || source.toLowerCase().includes('نموذج')
    ? 'مصدر الخزانة: استخرج بصمة الأسلوب والبنية والترويسة وطريقة عرض الوقائع والحجج والطلبات فقط. لا تُدرج أي وقائع أو أسماء أو تواريخ أو أرقام أو طلبات أو دفوع خاصة بالقضية النموذجية في تقرير القضية الحالية.'
    : source.toLowerCase().includes('تعليمات') || source.toLowerCase().includes('طلبات المحامي') || source.toLowerCase().includes('دفوع المحامي')
    ? 'مصدر تعليمات/طلبات/دفوع المحامي: احفظها كما وردت، وافصلها عن الوقائع والمعلومات المستخلصة من المستندات.'
    : 'مصدر وقائعي/مستندي: استخرج الوقائع والادعاءات والأدلة والتواريخ والأرقام والأسماء والصفات والطلبات والدفوع والتعارضات والنواقص مع مرجع المقطع.';
  const prompt = LEGAL_INTELLIGENCE_USER
    .replace('{{TASK}}', task)
    .replace('{{SOURCE}}', source)
    .replace('{{PART}}', String(part))
    .replace('{{TOTAL}}', String(total))
    .replace('{{TEXT}}', text)
    .replace('لا تلخصه في بضعة أسطر.', roleInstruction + '\\nلا تلخصه في بضعة أسطر.');
  return executeWithKeyRotation(async (ai, _key, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction: LEGAL_INTELLIGENCE_SYSTEM,
        temperature: 0.05,
        maxOutputTokens: 6144,
      },
    });
    const output = typeof response.text === 'string' ? response.text.trim() : '';
    if (!output) throw new Error('تعذر إنشاء تقرير الفهم القانوني من أحد أجزاء المستند.');
    return output;
  }, undefined, undefined, false, { deadlineAt: Date.now() + 240000 });
}

async function mergeReportParts(task: string, source: string, reports: string[]): Promise<string> {
  const mergeInstruction = `أنت محرر تقرير فهم قانوني. ادمج تقارير أجزاء المصدر التالية في تقرير قانوني واحد شامل ومنظم. لا تحذف واقعة أو اسماً أو صفة أو تاريخاً أو رقماً أو مبلغاً أو طلباً أو دفعاً أو دليلاً أو تناقضاً أو تحفظاً أو نقصاً. أزل التكرار فقط إذا كان مطابقاً تماماً، واحتفظ باختلاف الصياغة أو المصدر إذا كان قد يحمل معنى مختلفاً. لا تستنتج ما لم يرد في التقارير. احتفظ بمراجع المصدر والجزء. هذه عملية تنظيم وليست تلخيصاً.`;
  const mergedInputs = reports.map((report, index) => `[تقرير الجزء ${index + 1}]\n${report}`).join('\n\n');
  const mergePrompt = `المهمة: ${task}\nالمصدر: ${source}\n\n${mergeInstruction}\n\n${mergedInputs}`;
  return executeWithKeyRotation(async (ai, _key, model) => {
    const response = await ai.models.generateContent({
      model,
      contents: mergePrompt,
      config: {
        systemInstruction: LEGAL_INTELLIGENCE_SYSTEM,
        temperature: 0.05,
        maxOutputTokens: 8192,
      },
    });
    const output = typeof response.text === 'string' ? response.text.trim() : '';
    if (!output) throw new Error('تعذر دمج تقارير الفهم القانوني.');
    return output;
  }, undefined, undefined, false, { deadlineAt: Date.now() + 240000 });
}

/**
 * Reads source text in sequential, lossless chunks and builds a structured legal
 * context report. No source characters are clipped; each chunk is processed,
 * then the resulting reports are consolidated before the final task request.
 */
export async function prepareLegalIntelligenceReport(
  task: string,
  sources: LegalIntelligenceSource[],
): Promise<string> {
  const reports: string[] = [];
  for (const source of sources) {
    const value = typeof source?.text === 'string' ? source.text : '';
    if (!value.trim()) continue;
    const chunks = splitLosslessly(value);
    for (let index = 0; index < chunks.length; index++) {
      reports.push(await createReportPart(task, source.label || 'مستند غير مسمى', index + 1, chunks.length, chunks[index]));
    }
  }
  if (!reports.length) return '';
  let current = reports;
  while (current.length > 1) {
    const next: string[] = [];
    for (let index = 0; index < current.length; index += 3) {
      const batch = current.slice(index, index + 3);
      if (batch.length === 1) next.push(batch[0]);
      else next.push(await mergeReportParts(task, 'المصادر الأصلية المحددة في التقرير', batch));
    }
    current = next;
  }
  return `[تقرير العقل القانوني — تقرير فهم منظم وليس ملخصاً؛ مصدره النصوص المقدمة، ويجب الرجوع إلى الأصل عند أي جزء غير واضح]\n${current[0]}`;
}
