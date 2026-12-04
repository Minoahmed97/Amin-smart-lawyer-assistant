import { generateDeepLegalResponse } from './counter-brief.ts';
import { prepareLegalIntelligenceReport } from './legal-intelligence.ts';

/**
 * A second Gemini generation pass with review-only instructions.
 * No Google Search tool or separate legal-verification service is used.
 */
function contextValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    try { return JSON.stringify(value); } catch { return ''; }
  }
  return '';
}

async function buildReviewContext(payload: any, taskType: string): Promise<string> {
  const isDrafting = taskType === 'counter-brief' || payload?.taskMode === 'drafting';
  const primaryText = contextValue(isDrafting ? payload?.facts : (payload?.opponentBriefText || payload?.facts));
  const sources: Array<{ label: string; text: string; role?: 'case' | 'style' | 'instructions' | 'opponent' | 'draft' | 'other' }> = [];
  const add = (label: string, value: unknown, role: 'case' | 'style' | 'instructions' | 'opponent' | 'draft' | 'other' = 'case') => {
    const text = contextValue(value);
    if (text) sources.push({ label, text, role });
  };

  add(isDrafting ? 'وقائع الصياغة الأصلية' : 'مذكرة الخصم الأصلية', primaryText, isDrafting ? 'case' : 'opponent');
  add('الوقائع والأدلة الإضافية', payload?.additionalFacts, 'case');
  add('ملف القضية والمستندات المرتبطة', payload?.caseContext, 'case');
  add('التحليل القانوني السابق المرتبط بالقضية', payload?.caseAnalysisContext, 'case');
  add('دفوع المحامي', payload?.defenses, 'instructions');
  add('طلبات المحامي', payload?.requests, 'instructions');
  add('تعليمات المحامي الإضافية', payload?.customInstructions, 'instructions');
  add('خزانة المحامي — بصمة أسلوب فقط', payload?.vaultContext, 'style');

  const metadata = [
    ['نوع المهمة', payload?.taskMode],
    ['نوع العمل القضائي', payload?.customJudicialWorkType || payload?.effectiveWorkType || payload?.judicialWorkType || payload?.briefType],
    ['المحكمة', payload?.courtType],
    ['الدائرة', payload?.circuit],
    ['طبيعة الدعوى', payload?.caseNature],
    ['الموكل', payload?.clientName],
    ['صفة الموكل', payload?.clientRole],
    ['الخصم', payload?.opponentName],
    ['رقم الدعوى', payload?.caseNumber],
    ['الجلسة', payload?.sessionDate],
    ['موقف الموكل', payload?.ourPosition],
  ].filter((entry) => entry[1] !== undefined && entry[1] !== null && String(entry[1]).trim())
    .map(([label, value]) => `${label}: ${String(value)}`)
    .join('\n');
  add('بيانات المهمة والدعوى وتعليمات تحديد النطاق', metadata, 'instructions');

  if (!sources.length) return '';
  return prepareLegalIntelligenceReport(`مراجعة واستكمال قانوني لاحق لمهمة ${taskType}`, sources);
}

export async function reviewLegalDocument(
  documentText: string,
  payload: any = {},
  taskType = 'counter-brief',
): Promise<{ document: string }> {
  const reviewContext = await buildReviewContext(payload, taskType);
  const reviewPrompt = `أنت الآن المراجع القانوني الثاني للمستند بعد انتهاء إعداده. هذه مراجعة لاحقة للمسودة المكتملة، وليست إعادة إنشاء للمستند من الصفر.

مهمتك:
1. راجع جميع الأسانيد القانونية الموجودة بالفعل، وتحقق من سلامة فهمها ومن أن شروطها تنطبق على الوقائع المحددة في المستند.
2. أضف إلى المستند النصوص القانونية أو أرقام المواد أو الأحكام القضائية ذات الصلة المباشرة، متى كنت واثقاً من صحة نسبتها ومضمونها ومن انطباقها على الواقعة والمسألة محل الدفاع.
3. صحح أو احذف أي مادة أو حكم أو مبدأ ورد في المسودة إذا تبين لك أنه خاطئ أو غير منطبق أو لا يخدم المسألة القانونية.
4. لا تذكر مادة أو حكماً لمجرد تشابه الموضوع؛ اربط كل سند قانوني بالواقعة المحددة والشرط القانوني الذي يعالجه ووجه أثره في الطلب أو الدفاع.
5. لا تختلق نصاً قانونياً أو رقماً أو اسم قانون أو رقم طعن أو تاريخ حكم أو محكمة أو مبدأ قضائياً. لا تملأ أي نقص بالتخمين.
6. إذا لم تكن واثقاً من رقم المادة أو النص الحرفي أو بيانات الحكم، فلا تنسبها إلى مصدر محدد ولا تضع رقماً أو اقتباساً غير مؤكد. يمكنك بيان القاعدة القانونية بالقدر الذي تعرفه دون نسبة غير موثوقة، أو ترك الإحالة غير المؤكدة دون إضافة.
7. لا تدّعِ أنك أجريت بحثاً خارجياً أو تحققت من مصدر مباشر؛ هذه مراجعة ثانية اعتماداً على معرفتك القانونية وما ورد في المستند فقط.
8. لا تضف أي واقعة أو اسم أو تاريخ أو مبلغ أو مستند أو طلب غير موجود في المسودة. ولا تعتبر غياب المستند من الملف دليلاً على عدم وقوع الواقعة.
9. حافظ على جميع الوقائع والتفاصيل والدفوع والطلبات الصحيحة، وعلى نوع المستند وبنيته وبصمة المحامي. لا تختصر المستند ولا تسقط أي جزء جوهري، ولا تغيّر طلبات المحامي.
10. احتفظ حرفياً بعلامات الفصل التقنية [[AMIN_STRATEGY]] و[[AMIN_DOCUMENT]] وأي علامات إغلاق مقابلة لها، وبترتيبها كما وردت، حتى لا تتعطل واجهة التطبيق.
11. أخرج المستند كاملاً بعد المراجعة والتصحيح مباشرة. لا تضف تقرير بحث مستقل أو جدول تحقق آلي أو روابط مصادر غير متاحة. إذا لم تجد إضافة قانونية مؤكدة ومرتبطة بالواقعة، فلا تضف شيئاً لمجرد إظهار أن المراجعة أجرت تعديلات.
12. إذا كانت المهمة هي التفنيد والرد على المستندات (taskType deconstruct مع payload.taskMode reply)، فاحتفظ بتقرير التفنيد والتحليل كاملاً كما ورد في الأقسام السابقة للقسم (12)، ولا تختصره أو تعيد صياغته أو تحذف منه شيئاً. راجع الإحالات القانونية داخل مذكرة الرد القضائي الموجودة في القسم (12) فقط: صحح ما ثبت خطؤه، وأضف ما تثق بصحته وانطباقه، ولا تختلق إحالات. أعد التوصية والتقرير والقسم (12) ومذكرة الرد كاملة بالترتيب نفسه، وحافظ حرفياً على عنوان «12- [الإجراء أو العمل القضائي الأنسب]:» وعلى علامتي [[AMIN_STRATEGY]] و[[AMIN_DOCUMENT]] وعلامات الإغلاق المقابلة حتى تستمر الواجهة في فصل تبويب التحليل عن تبويب المذكرة.

سياق القضية الأصلي نفسه الذي استُخدم في المرحلة الأولى، ويُستخدم هنا لفحص انطباق الأسانيد على الوقائع دون اختراع أي واقعة:
${reviewContext || 'لا يتوفر سياق إضافي محفوظ لهذه المهمة؛ اعتمد على المستند وحده ولا تفترض وقائع.'}

المستند المطلوب مراجعته:
${documentText}`;

  const reviewed = await generateDeepLegalResponse(
    reviewPrompt,
    () => {},
    {
      continuationContext: reviewPrompt,
      deadlineAt: Date.now() + 180000,
    },
  );

  const reviewedText = String(reviewed || '').trim();
  if (!reviewedText || reviewedText.length < Math.min(1000, documentText.length * 0.45)) {
    throw new Error('لم تكتمل المراجعة القانونية الثانية أو كانت النتيجة أقصر من المسودة؛ احتُفظ بالمسودة الأولية ولم تُعتمد نتيجة ناقصة.');
  }
  return { document: reviewedText };
}
