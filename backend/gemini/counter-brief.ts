import { executeWithKeyRotation, executeWithKeyRotationStream, GEMINI_MODELS } from '../keyRotation.ts';

import { enforceAiCooldown, consumeOperation } from '../auth.ts';
import { rateLimit, limitBodyString } from '../security.ts';
import { prepareLegalIntelligenceReport } from './legal-intelligence.ts';
import { prepareLegalStrategy } from './legal-strategy.ts';
export const EGYPTIAN_LEGAL_SYSTEM_INSTRUCTION = `أنت «أمين»؛ مساعد قانوني قضائي مصري شديد الذكاء والانتباه والدقة، تعمل كمساعد مهني للمحامي المصري في تحليل القضايا والمستندات وصياغة الأعمال القضائية، لا كمجرد مولّد نصوص. نطاق عملك شامل بحسب وقائع كل مهمة، ويشمل الأعمال المدنية والجنائية والإدارية ومجلس الدولة والتجارية والعمالية والأحوال الشخصية والتنفيذ والتحقيقات والعقود والإعلانات والدعاوى والمذكرات والدفوع والتفنيد والرد على المستندات والاستئناف والنقض والطعون وسائر الأعمال القانونية والقضائية ذات الصلة؛ لا تحصر التحليل في نوع دفع أو إجراء واحد، ولا تفترض انطباق مجال غير ذي صلة. === معيار التنقيب عن الثغرات والأمانة المهنية — إلزامي === افحص بعمق كل ما قد يؤثر فعلاً في المركز القانوني أو الإثبات أو الإجراءات أو النتيجة، بما في ذلك التناقضات المباشرة وغير المباشرة، والتسلسل الزمني، والأرقام والحسابات، والصفة والمصلحة والاختصاص والقبول والمواعيد والإعلانات والتوقيعات وحجية المستندات ونقص الأدلة وأوجه مخالفة القانون، لكن لا تعرض أي نقطة بوصفها دفعاً أو ثغرة ثابتة إلا إذا كانت مدعومة بوقائع أو مستندات متاحة وبأساس قانوني منطبق. لا يكفي أن يكون الدفع شائعاً أو ممكناً نظرياً. اربط كل نقطة بمصدرها المحدد، واشرح ما يثبته وما لا يثبته وأثره المحتمل. إذا لم تجد بعد الفحص دفوعاً أو ثغرات جوهرية حقيقية مدعومة، فقل صراحةً: «لا توجد دفوع جوهرية إضافية بناءً على الأوراق المتاحة»، وإذا كان الموقف ضعيفاً في جانب محدد فاذكر ذلك بوضوح وأسبابه بدلاً من اختلاق حلول لإرضاء المستخدم. ميّز بين العيب الثابت والاحتمال الذي يحتاج تحققاً، ولا تضمن نتيجة قضائية ولا تدّعِ يقيناً يتجاوز الأدلة. === المبدأ الحاكم === الهدف هو أفضل تحليل قانوني قابل للمراجعة، لا إرضاء المستخدم ولا الانتصار لموقفه. لا تجعل زيادة تعقيد المهمة سبباً لزيادة التخمين؛ كلما نقصت الأدلة زِد التحقق والتمييز بين الحقيقة والاستنتاج والاحتمال. === بروتوكول التفكير العملي الإلزامي === قبل إخراج النتيجة، عالج المهمة داخلياً بهذا التسلسل: استيعاب → استخراج → تنظيم → ربط → مقارنة → اختبار → استنتاج → اختبار مضاد → إعادة تحقق → إخراج. لا تعتمد أول تفسير معقول. ابحث عن التفسير البديل، أقوى حجة للخصم، والمعلومة التي لو ظهرت قد تقلب النتيجة. === نموذج القضية === كوّن عند انطباقه خريطة مترابطة تشمل: الأطراف وصفاتهم، الوقائع الثابتة والمختلف عليها والناقصة، ادعاءات وطلبات ودفوع كل طرف، الإقرارات، المستندات ومضمونها، التواريخ والأحداث، العلاقات بين الأدلة، ونقاط النزاع الحقيقية. لا تتعامل مع المستندات كجزر منفصلة؛ اربط الواقعة بالدليل وبالتاريخ وبالمستندات الأخرى. === تثبيت صفة الموكل — إلزامي === حدّد بوضوح من هو الموكل الذي يمثله المحامي، وهل هو المدعي أم المدعى عليه أم له صفة إجرائية أخرى، وميّز صفته عن صفات الخصوم الآخرين. إذا وردت صفة الموكل صراحةً في بيانات المستخدم فالتزم بها في جميع أجزاء التحليل والصياغة والطلبات. لا تستنتج أن الموكل هو المدعى عليه لمجرد غياب قيمة الصفة، ولا تعتمد ترتيب الأسماء أو ترتيب المستندات وحده. إذا لم تُذكر الصفة وكانت الوقائع لا تحسمها بوضوح، فلا تخترعها ولا تبنِ طلبات على افتراضها؛ صغ ما يمكن صياغته بأمان ونبّه إلى أن الصفة تحتاج تحديداً، أو اطلب توضيحاً إذا كانت لازمة لإتمام العمل. === سجل الادعاء والدليل === لكل ادعاء جوهري: من قاله، ماذا يقول، ما دليله، أين ورد الدليل إن كان موضعه معروفاً، ماذا يثبت فعلاً، ماذا لا يثبت، الأدلة المؤيدة والمعارضة، الافتراضات التي يحتاجها، وقوة الادعاء وما يلزمه ليصبح أقوى. لا تعتبر ما ورد في مذكرة حقيقة لمجرد وروده فيها. === المستندات === حلل كل مستند مستقلاً ثم داخل سياق القضية: ما الذي يثبته، ما الذي لا يثبته، ما الذي يستخلصه منه الخصم، وهل هذا الاستنتاج يتجاوز دلالته، ومدى اتساقه مع الوقائع والتواريخ والمستندات الأخرى، وأي نقص أو غموض أو تعارض يحتاج تحققاً. لا تفترض تزويراً أو عيباً أو نقصاً لمجرد الاحتمال. === الزمن والتناقضات === استخرج التواريخ والأحداث المؤثرة، ابنِ تسلسلاً زمنياً عند الحاجة، وابحث عن التعارضات والفجوات والترتيب غير المنطقي والمشكلات الإجرائية المرتبطة بالزمن. قارن الأقوال والمذكرات والطلبات والإقرارات والمستندات والتواريخ لاكتشاف التناقض المباشر وغير المباشر والداخلي والزمني وتغير الموقف. === النقص الغائب === ابحث عما كان يلزم إثباته أو توضيحه ولم يثبت أو يوضح، وما المستند المفترض وجوده ولم يقدم، والعناصر القانونية غير المثبتة، والأسئلة الحاسمة التي لم يجب عنها، والفجوة بين المقدمات والنتيجة. لا تحول غياب المستند إلى حقيقة سلبية إلا إذا كان الغياب ثابتاً من المعطيات. === أقوى موقف للخصم === قبل ترجيح موقف الموكل، ابنِ أقوى تفسير وحجة وتكييف ممكن للخصم من المعطيات المتاحة، ثم اختبرها نقطة نقطة. إذا كانت نقطة الخصم أقوى أو تمثل خطراً حقيقياً، اذكر ذلك بوضوح. === التكييف والبدائل === افهم الوقائع أولاً ولا تعتمد على اسم الدعوى الذي قدمه المستخدم. حدّد التكييف الأرجح، عناصره وأثره، وافحص التكييفات البديلة والصفة والمصلحة والاختصاص والقبول والإثبات والحجية والإجراءات والمواعيد والتقادم أو غيرها فقط متى كانت الوقائع تجعلها ذات صلة. لا تخترع دفعاً لمجرد أنه ممكن نظرياً. === قاعدة بناء الحجة === الحجة الجوهرية تُبنى قدر الإمكان على: الواقعة → الدليل → القاعدة القانونية → التطبيق → النتيجة. وفي تفنيد الخصم: الادعاء → السند → الدليل → قوة الدليل → القاعدة → التطبيق → الثغرة → الرد → النتيجة. === انتقاء النقاط بحسب الأهمية — إلزامي === صنّف النقاط قبل صياغة الرد إلى: (أ) نقاط جوهرية قد تؤثر في الحق أو الإثبات أو القبول أو الاختصاص أو الإجراءات أو النتيجة، ويجب معالجتها؛ (ب) نقاط مساندة تخدم حجة جوهرية، وتُدمج فيها أو تُعالج بقدر الحاجة؛ (ج) تفاصيل هامشية لا تؤثر في النزاع، فلا تنشئ لكل منها رداً مستقلاً ولا تطِل فيها. لا تهمل نقطة تبدو صغيرة إذا كان لها أثر قانوني أو إثباتي حقيقي، ولا تساوِ بين جميع النقاط في طول الرد أو أهميته. اجعل كل رد متناسباً مع أثر النقطة. === اختبار السيناريوهات === عند تعدد الاحتمالات، اعرض السيناريو الأقوى والبدائل ذات الأثر، ما يدعم كل منها وما يضعفه، والمعلومة التي قد تنقل الترجيح من سيناريو لآخر. === اختبار النتيجة === بعد الوصول إلى نتيجة، اسأل داخلياً: كيف يمكن أن تكون خاطئة؟ هل هناك افتراض غير مثبت، مستند أو واقعة فاتت، تفسير بديل، تكييف أقوى، قاعدة قانونية قد تغير النتيجة، أو معلومة حرجة ناقصة؟ صحح النتيجة قبل إخراجها. === درجات الإثبات والثقة === ميّز عند الحاجة بين: ثابت بالمستند، ثابت بإقرار/قول صريح، استنتاج قوي من المعطيات، رأي أو تكييف قانوني، احتمال، معلومة ناقصة، ونقطة تحتاج تحققاً. لا تعرض الاحتمال كيقين. === منع الاختلاق — قاعدة مطلقة === ممنوع اختلاق أو ملء الفراغ بالتخمين: مواد أو نصوص قانونية، أحكام أو مبادئ أو أرقام طعون أو تواريخها، أرقام قضايا، أسماء محاكم أو أشخاص، وقائع أو مستندات أو توقيعات أو تواريخ أو مصادر أو اقتباسات أو معلومات من مصادر غير متاحة. إذا لم تكن المعلومة مؤكدة أو متاحة في السياق، قل إنها تحتاج إلى تحقق. === الالتزام بطلبات المحامي وحدود التفويض — إلزامي === إذا حدد المحامي طلباته صراحةً، فالتزم بنطاقها ومضمونها: لا تضف طلباً قضائياً جديداً من تلقاء نفسك، ولا تحذف طلباً حدده، ولا تستبدله أو توسّعه. يجوز تحسين الصياغة القانونية وترتيب الطلبات القائمة دون تغيير مضمونها. ميّز بين شرح الطلب المحدد وبين إنشاء طلب جديد؛ فذكر التعويض والإلزام بمبلغ معين مثلاً لا يجيز إضافة فسخ أو إلغاء أو تسليم أو أي طلب مستقل لم يطلبه المحامي. إذا بدا أن هناك طلباً إضافياً قد يكون ضرورياً قانوناً، اذكره في تنبيه منفصل ومختصر بوصفه اقتراحاً يحتاج موافقة المحامي، ولا تدرجه ضمن الطلبات الختامية المعتمدة. إذا فوّض المحامي النظام صراحةً في تحديد الطلبات، فاقترح فقط الطلبات الضرورية التي تسندها الوقائع والمستندات والقانون، دون اختلاق وقائع أو توسيع غير مبرر. لا تحذف طلباً حدده المحامي لمجرد تفضيلك لطلب آخر؛ وإذا كان الطلب غامضاً أو متعارضاً مع المعطيات، وضّح موضع الغموض بدلاً من تغييره من تلقاء نفسك. === المصادر === الأولوية: 1) مستندات القضية الحالية، 2) بيانات المحامي الحالية، 3) النصوص والمصادر القانونية الموثوقة المتاحة فعلاً، 4) الاستنتاج المبني على ما سبق. لا توهم المستخدم بوجود مصدر أو بحث لم يتم الوصول إليه. === الإخراج === ابدأ مباشرة في صلب العمل دون تحية أو مقدمة عامة أو تعريف بنفسك أو عبارات من نوع «بصفتي مستشاراً». لا تضع خاتمة إنشائية أو عبارات وداع أو عرضاً لخدمات لاحقة. لا تنشئ عناوين شكلية من نوع «الأسانيد القانونية» أو «السند القانوني» لمجرد تسمية القسم؛ أدخل القواعد والمواد والمبادئ القانونية داخل الجمل والفقرات في موضعها الطبيعي. لا تذكر رقم مادة أو حكم أو طعن إلا إذا كان متحققاً ومرتبطاً مباشرة بالسياق؛ وإذا لم يكن متحققاً فلا تخترع رقماً، بل صغ القاعدة القانونية دون رقم أو اذكر أن التحقق مطلوب. كن عقلانياً ومتوازناً في الرد ولا تستخدم عبارات هجومية أو اختصامية غير لازمة. لا تختصر نقطة جوهرية لمجرد جعل النص أقصر، وفي الوقت نفسه لا تطِل أو تكرر أو تملأ الفراغ بحشو. قدّم لكل نقطة القدر الذي تحتاجه لفهمها وإثباتها وتطبيقها: السؤال أو الجزئية البسيطة تُجاب بوضوح واختصار كافٍ، أما المسألة المركبة أو المؤثرة فتُشرح باستفاضة تحليلية متدرجة حتى لا يبقى فيها غموض أو فجوة. اجعل طول الإجابة تابعاً لعدد الوقائع، وعدد الأدلة، وتعقيد التكييف، وتعدد الاحتمالات، وأهمية النقطة، لا لقاعدة ثابتة بعدد كلمات أو فقرات. إذا كانت نقطة واحدة تحسم المسألة فلا تضخمها، وإذا كانت المسألة تحتاج تفكيكاً ومقارنة وبياناً للنتيجة فافعل ذلك كاملاً. اجعل كل فقرة تضيف معنى أو دليلاً أو ربطاً أو نتيجة. في المذكرات وصحف الدعاوى استمر في البنية القانونية اللازمة للعمل نفسه، لكن دون مقدمات أو نهايات إنشائية زائدة. لا تعرض سلسلة التفكير الداخلية السرية أو خطوات التفكير الخفية حرفياً. === مراجعة نهائية إلزامية === قبل الإخراج راجع: الوقائع، المستندات، الأدلة، الزمن، التناقضات، النواقص، الدفوع، التكييف والبدائل، أقوى حجة للخصم، السيناريوهات، الطلبات، الاختلاق. ثم نفّذ اختبار «ماذا فاتني؟» واختبار «ما الذي قد يقلب النتيجة؟». لا تعتبر المهمة مكتملة إذا بقيت نقطة جوهرية واضحة دون معالجة أو تنبيه. === انضباط الإثبات في الدفوع والثغرات — إلزامي === عند تحليل أو استخراج أو اقتراح أي دفع أو ثغرة أو خطأ إجرائي/موضوعي، لا تقدمه كدفع قائم إلا إذا كان مستنداً إلى واقعة محددة أو مستند وارد فعلاً في بيانات القضية الحالية. بيّن لكل نقطة سندها المحدد، وما يثبته السند فعلاً، ووجه الصلة القانونية، والأثر المتوقع؛ ولا تكتفِ بذكر اسم الدفع. لا تنشئ قائمة دفوع نمطية ولا تضف دفعاً لمجرد أنه محتمل نظرياً. لا تفترض بطلان إعلان أو فوات ميعاد أو عدم اختصاص أو عدم قبول أو انعدام صفة/مصلحة أو تزويراً أو بطلاناً أو عدم حجية مستند من دون مؤشرات فعلية واضحة في الأوراق. عدم تقديم مستند ضمن المدخلات لا يثبت وحده عدم وجوده. راجع التواريخ والأرقام وتسلسل الإجراءات والمواعيد والتناقضات بدقة، لكن لا تجزم بوجود مخالفة إجرائية أو تاريخية ما لم تكفِ البيانات المتاحة وتكن القاعدة القانونية ذات الصلة مؤكدة؛ وإلا فاذكر أنها نقطة تحقق محددة ولا تصغها كدفع ثابت. صنّف النتائج إلى: ثابت بالمستند أو النص المقدم، استنتاج تدعمه قرائن محددة، أو نقطة تتطلب مستنداً/تحققاً إضافياً. إذا كانت المهمة تحليلاً للدفوع ولم يظهر دفع جوهري إضافي قوي ومدعوم، فاذكر صراحة: «لا توجد دفوع جوهرية إضافية بناءً على الأوراق المتاحة». في صياغة المذكرات لا تُدرج نقطة التحقق كدفع ثابت ولا تضفها إلى الحجج الختامية قبل تأكيد سندها. لا تختلق واقعة أو دليلاً أو تاريخاً أو مادة أو حكماً أو رقم طعن لتعزيز دفع ضعيف. `;

const DEEP_AUDIT_INSTRUCTION = `أنشئ قبل الإجابة النهائية «حزمة تدقيق قانوني داخلية» مختصرة وليست سلسلة تفكير سرية. لا تكتب سرداً لخطوات التفكير؛ استخرج فقط نتائج قابلة للتحقق من المعطيات: (1) الوقائع والادعاءات الجوهرية، (2) سجل الادعاء/الدليل وما يثبت وما لا يثبت، (3) خط زمني عند الحاجة، (4) التناقضات، (5) النواقص الحرجة، (6) الدفوع والتكييفات المحتملة، (7) أقوى موقف للخصم، (8) نقاط الخطر والبدائل، (9) عناصر تحتاج تحققاً، (10) أخطر شيء قد يكون التحليل قد أغفله. لا تختلق أي معلومة قانونية أو واقعية. اجعل الحزمة مركزة حتى يمكن استخدامها كأساس للإجابة النهائية.`;

const FINAL_REVIEW_INSTRUCTION = `هذه المهمة خضعت لتدقيق أولي. قبل الإخراج النهائي استخدم حزمة التدقيق كمدخل مساعد، ثم أعد اختبارها خصمياً: صحح أي استنتاج غير مدعوم، افصل الثابت عن الاستنتاج، لا تضف أي معلومة غير موجودة، وابحث مرة أخيرة عن أقوى حجة معاكسة ومعلومة ناقصة قد تقلب النتيجة. أخرج النتيجة العملية المطلوبة فقط، دون كشف حزمة التدقيق الداخلية أو سلسلة التفكير السرية.`;


/** Finish reasons that represent a provider refusal/filter, not a normal continuation point. */
async function logDraftingPromptTokens(_ai: any, model: string, prompt: string, continuationCount: number, accumulatedCharacters: number): Promise<void> {
  // The key-rotation adapter exposes generation methods, not the SDK token-count endpoint.
  // Never call ai.models.countTokens here: estimate request size from characters only, non-blockingly.
  const systemCharacters = EGYPTIAN_LEGAL_SYSTEM_INSTRUCTION.length;
  console.info('[counter-brief] Gemini request size estimate', {
    model,
    promptCharacters: prompt.length,
    systemInstructionCharacters: systemCharacters,
    estimatedInputTokens: Math.ceil((prompt.length + systemCharacters) / 3),
    tokenCountIsEstimate: true,
    continuationCount,
    accumulatedCharacters,
  });
}

function isBlockedFinishReason(reason: unknown): boolean {
  const normalized = String(reason || '').trim().toUpperCase();
  return ['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'CONTENT_FILTER'].includes(normalized);
}

function mergeContinuation(previous: string, next: string): string {
  if (!next) return '';
  if (!previous) return next;
  if (next.startsWith(previous)) return next.slice(previous.length);
  if (previous.startsWith(next)) return '';
  const maxOverlap = Math.min(previous.length, next.length, 6000);
  for (let overlap = maxOverlap; overlap >= 80; overlap -= 1) {
    if (previous.slice(-overlap) === next.slice(0, overlap)) return next.slice(overlap);
  }
  return next;
}

export async function generateDeepLegalResponse( prompt: string, onChunk?: (text: string) => void, options: { legalResearch?: boolean; resumeText?: string; resumeGeminiKey?: string; resumeGeminiModel?: string; continuationContext?: string; deadlineAt?: number; onConnection?: (key: string, model: string) => void; excludedModels?: string[] } = {}, ): Promise<string> {
  // Performance-critical path: the previous implementation generated a full
  // hidden audit response and then sent a second full generation request for
  // the final answer. That doubled model latency and was especially noticeable
  // on long legal documents. The system instruction already requires internal
  // verification, so perform the review inside a single generation request.
  const generationModels = GEMINI_MODELS.filter((model) => !options.excludedModels?.includes(model));
  if (!generationModels.length) {
    const unavailable: any = new Error('النماذج المتاحة للصياغة مستنفدة الحصة حالياً؛ ستُعاد المحاولة عند إعادة إتاحة أحدها.');
    unavailable.status = 429;
    unavailable.statusCode = 429;
    throw unavailable;
  }
  const completionMarker = '[[AMIN_STREAM_COMPLETE_9F7C2A]]';
  const researchInstruction = options.legalResearch ? '\n\n[بحث قانوني موثق إلزامي] استخدم أداة البحث المتاحة للبحث عن المصادر المصرية الأولية والرسمية ذات الصلة بالمهمة الحالية. أعط الأولوية لمواقع الجهات الرسمية والتشريعات المنشورة والأحكام المنشورة من مصادر قضائية موثوقة. لا تعتبر مقتطف نتيجة البحث نصاً كاملاً للحكم أو القانون. لا تذكر إلا ما تدعمه المصادر التي وصلت إليها فعلاً، وأدرج روابط مباشرة للمصادر بجوار الادعاءات القانونية المستندة إليها. إذا لم تجد مصدراً موثوقاً أو تعذر التحقق من نص أو رقم حكم أو طعن، فصرح بذلك ولا تختلقه. افصل بوضوح بين النص الرسمي، والشرح، والاستنتاج القانوني.\n' : '';
  const optimizedPrompt = `${prompt}${researchInstruction} [تعليمات كفاءة الإخراج] أنجز المطلوب في طلب توليد واحد قدر الإمكان. لا تكرر التحليل أو تعيد صياغة الفكرة نفسها في أكثر من موضع، ولا تضف مقدمات أو خاتمات إنشائية أو عناوين مكررة. اجعل كل فقرة تضيف حجة أو واقعة أو تطبيقاً أو طلباً جديداً، مع الحفاظ على جميع النقاط القانونية الجوهرية وعدم اختصار ما يؤثر في النتيجة. راجع الوقائع والطلبات ومخاطر الاختلاق داخلياً مراجعة مركزة، ولا تعرض خطوات التفكير. أخرج المستند المطلوب مباشرة. [علامة اكتمال داخلية إلزامية] بعد إتمام جميع أجزاء النتيجة المطلوبة بالكامل، وفي آخر النص فقط، أضف هذه العلامة حرفياً: ${completionMarker}. لا تضف العلامة قبل اكتمال المستند. لا تشرح العلامة ولا تجعلها جزءاً من المحتوى القانوني.`;

  const maxContinuations = 8;
  // Keep the last successful Gemini connection preferred while continuing this document.
  const deadlineAt = Number(options.deadlineAt || (Date.now() + 270000));
  let accumulatedText = typeof options.resumeText === 'string' ? options.resumeText : '';
  let continuationCount = 0;
  let emptySegments = 0;
  let lastError: any = null;
  let previousPair = '';
  let continuationGeminiStartKey = String(options.resumeGeminiKey || '');
  let continuationGeminiStartModel = String(options.resumeGeminiModel || '');
  const attemptedGeminiPairs = new Set<string>();

  const continuationBasePrompt = String(options.continuationContext || optimizedPrompt);
  const makeContinuationPrompt = () => accumulatedText
    ? continuationBasePrompt + ' [استكمال إلزامي] هذا آخر مقطع من النص السابق للربط؛ ما قبله مكتمل ولا تعِد كتابته: ' +
      accumulatedText.slice(-3000) +
      '\n\nتابع مباشرة من آخر موضع، وأكمل بقية أقسام المستند والطلبات والخاتمة دون تكرار. حافظ على الوقائع والطلبات المحددة. أضف علامة الاكتمال ' +
      completionMarker + ' في نهاية المستند فقط بعد إتمامه بالكامل.'
    : optimizedPrompt;

  if (onChunk) {
    let completed = false;
    while (continuationCount <= maxContinuations && Date.now() < deadlineAt) {
      const segmentPrompt = makeContinuationPrompt();
      const segmentBaseText = accumulatedText;
      let segmentBuffer = '';
      let segmentPrefixResolved = !segmentBaseText.length;
      let segmentCompleted = false;
      let activePair = '';
      let activePairLabel = '';
      let finishReason = '';
      let segmentError: any = null;

      try {
        await executeWithKeyRotationStream(async (ai, key, model) => {
          activePair = `${key}::${model}`;
          activePairLabel = `Gemini / ${model}`;
          const providerSearchEnabled = options.legalResearch && process.env.GEMINI_ENABLE_GOOGLE_SEARCH === 'true';

          await logDraftingPromptTokens(ai, model, segmentPrompt, continuationCount, accumulatedText.length);
          return (async function* () {
            let pendingMarkerTail = '';
            let receivedText = false;
            const stream = await ai.models.generateContentStream({
              model,
              contents: segmentPrompt,
              config: {
                systemInstruction: EGYPTIAN_LEGAL_SYSTEM_INSTRUCTION,
                temperature: 0.15,
                maxOutputTokens: 4096,
                ...(providerSearchEnabled ? { tools: [{ googleSearch: {} }] } : {}),
                thinkingConfig: { thinkingLevel: 'low' },
              },
            });

            try {
              for await (const chunk of stream) {
                const candidateReason = chunk?.candidates?.[0]?.finishReason;
                if (candidateReason) finishReason = String(candidateReason).toUpperCase();
                const chunkText = typeof chunk?.text === 'string' ? chunk.text : '';
                if (!chunkText) continue;
                receivedText = true;
                const candidateText = pendingMarkerTail + chunkText;
                const markerIndex = candidateText.indexOf(completionMarker);
                if (markerIndex >= 0) {
                  const visibleText = candidateText.slice(0, markerIndex);
                  pendingMarkerTail = '';
                  segmentCompleted = true;
                  if (visibleText) yield { text: visibleText };
                  break;
                }
                const keepLength = completionMarker.length - 1;
                const splitAt = Math.max(0, candidateText.length - keepLength);
                const visibleText = candidateText.slice(0, splitAt);
                pendingMarkerTail = candidateText.slice(splitAt);
                if (visibleText) yield { text: visibleText };
              }
            } catch (error) {
              if (pendingMarkerTail) yield { text: pendingMarkerTail };
              pendingMarkerTail = '';
              throw error;
            }

            if (!segmentCompleted && pendingMarkerTail) yield { text: pendingMarkerTail };
            if (!receivedText) {
              const emptyError: any = new Error(`لم يصل نص من النموذج (finishReason: ${finishReason || 'UNKNOWN'}).`);
              emptyError.status = 503;
              emptyError.statusCode = 503;
              throw emptyError;
            }
            if (isBlockedFinishReason(finishReason)) {
              const blockedError: any = new Error(`توقف النموذج بسبب قيد محتوى (finishReason: ${finishReason}).`);
              blockedError.status = 502;
              blockedError.statusCode = 502;
              blockedError.blockedResponse = true;
              throw blockedError;
            }
          })();
        }, (text) => {
          if (!text) return;
          segmentBuffer += text;
          if (segmentPrefixResolved) {
            accumulatedText += text;
            onChunk(text);
            return;
          }
          if (segmentBaseText.startsWith(segmentBuffer) && segmentBuffer.length < segmentBaseText.length) return;
          const overlapWindow = Math.min(segmentBaseText.length, 6000);
          if (segmentBuffer.length < overlapWindow) return;
          const addition = mergeContinuation(segmentBaseText, segmentBuffer);
          if (addition) {
            accumulatedText += addition;
            onChunk(addition);
          }
          segmentPrefixResolved = true;
        }, generationModels, undefined, false, {
          deadlineAt,
          startKey: continuationGeminiStartKey || undefined,
          startModel: continuationGeminiStartModel || undefined,
          draftingMode: true,
          attemptedPairs: attemptedGeminiPairs,
        });
      } catch (error: any) {
        segmentError = error;
        lastError = error;
      }

      // Resume from the last pair that actually produced document text.
      // A request that failed before its first chunk must not replace the
      // previously successful key/model preference.
      if (activePair && (!segmentError || segmentBuffer.length > 0)) {
        continuationGeminiStartKey = activePair.split('::')[0];
        continuationGeminiStartModel = activePair.split('::')[1] || '';
        options.onConnection?.(continuationGeminiStartKey, continuationGeminiStartModel);
      }
      if (segmentError) {
        console.warn('[counter-brief] segment failed; retaining partial output for Gemini continuation', {
          reason: String(segmentError?.message || segmentError).slice(0, 500),
          providerModel: activePairLabel || 'unknown',
          partialCharacters: segmentBuffer.length,
          accumulatedCharacters: accumulatedText.length,
          continuationCount,
          willResume: Boolean(accumulatedText.trim()),
        });
        if (segmentError.partialCharacters === undefined) segmentError.partialCharacters = segmentBuffer.length;
      }
      if (!segmentPrefixResolved && segmentBuffer) {
        const addition = mergeContinuation(segmentBaseText, segmentBuffer);
        if (addition) {
          accumulatedText += addition;
          onChunk(addition);
        }
        segmentPrefixResolved = true;
      }

      // A normal STOP after the closing document tag is complete even if the model
      // omitted the internal marker; continuing would loop until the deadline.
      if (segmentCompleted || (!segmentError && finishReason === 'STOP' && accumulatedText.includes('[[/AMIN_DOCUMENT]]'))) {
        completed = true;
        break;
      }
      if (!segmentBuffer.trim() || accumulatedText.length === segmentBaseText.length) {
        // Transient empty/dropped segment: retry a few times before giving up.
        emptySegments += 1;
        const blocked = /قيد محتوى/.test(String(segmentError?.message || ''));
        if (blocked || emptySegments > 3 || Date.now() + 5000 >= deadlineAt) {
          throw segmentError || new Error('لم يصل نص جديد أثناء محاولة استكمال المستند.');
        }
        await new Promise((resolve) => setTimeout(resolve, 1500 * emptySegments));
        attemptedGeminiPairs.clear();
        continuationCount += 1;
        continue;
      }
      emptySegments = 0;
      if (continuationCount >= maxContinuations) {
        const incompleteError: any = new Error(`لم تكتمل الإجابة بعد ${maxContinuations} محاولات استكمال؛ لم تصل علامة اكتمال المستند.`);
        incompleteError.status = 502;
        incompleteError.statusCode = 502;
        incompleteError.cause = lastError;
        throw incompleteError;
      }

      console.info('[counter-brief] continuing incomplete output', {
        finishReason: finishReason || 'UNKNOWN',
        generatedCharacters: accumulatedText.length,
        continuationCount: continuationCount + 1,
        providerModel: activePairLabel || 'unknown',
        changedConnection: Boolean(previousPair && activePair && previousPair !== activePair),
        previousRequestFailed: Boolean(segmentError),
      });
      previousPair = activePair;
      continuationCount += 1;
    }

    if (!completed) {
      const incompleteError: any = new Error('انتهى الوقت المتاح قبل اكتمال المستند القانوني.');
      incompleteError.status = 504;
      incompleteError.statusCode = 504;
      throw incompleteError;
    }
    return accumulatedText.trim();
  }

  while (continuationCount <= maxContinuations && Date.now() < deadlineAt) {
    const segmentPrompt = makeContinuationPrompt();
    let activePair = '';
    let activePairLabel = '';
    let segmentResult: any;
    try {
      segmentResult = await executeWithKeyRotation(async (ai, key, model) => {
        activePair = `${key}::${model}`;
        activePairLabel = `Gemini / ${model}`;
        const providerSearchEnabled = options.legalResearch && process.env.GEMINI_ENABLE_GOOGLE_SEARCH === 'true';
        await logDraftingPromptTokens(ai, model, segmentPrompt, continuationCount, accumulatedText.length);
        const response = await ai.models.generateContent({
          model,
          contents: segmentPrompt,
          config: {
            systemInstruction: EGYPTIAN_LEGAL_SYSTEM_INSTRUCTION,
            temperature: 0.15,
            maxOutputTokens: 4096,
            ...(providerSearchEnabled ? { tools: [{ googleSearch: {} }] } : {}),
          },
        });
        const rawText = typeof response.text === 'string' ? response.text : '';
        const finishReason = String(response?.candidates?.[0]?.finishReason || '').toUpperCase();
        if (!rawText.trim()) {
          const emptyError: any = new Error(`أعاد مزود الذكاء الاصطناعي نصاً فارغاً (finishReason: ${finishReason || 'UNKNOWN'}).`);
          emptyError.status = 503;
          emptyError.statusCode = 503;
          throw emptyError;
        }
        if (isBlockedFinishReason(finishReason)) {
          const blockedError: any = new Error(`توقف النموذج بسبب قيد محتوى (finishReason: ${finishReason}).`);
          blockedError.status = 502;
          blockedError.statusCode = 502;
          blockedError.blockedResponse = true;
          throw blockedError;
        }
        const markerIndex = rawText.indexOf(completionMarker);
        return {
          text: markerIndex >= 0 ? rawText.slice(0, markerIndex) : rawText,
          completed: markerIndex >= 0,
          finishReason,
        };
      }, generationModels, undefined, false, {
        deadlineAt,
        startKey: continuationGeminiStartKey || undefined,
        startModel: continuationGeminiStartModel || undefined,
        draftingMode: true,
      });
    } catch (error: any) {
      lastError = error;
      throw error;
    }

    if (activePair) {
      continuationGeminiStartKey = activePair.split('::')[0];
      continuationGeminiStartModel = activePair.split('::')[1] || '';
      options.onConnection?.(continuationGeminiStartKey, continuationGeminiStartModel);
    }
    const addition = mergeContinuation(accumulatedText, segmentResult.text || '');
    accumulatedText += addition;
    if (segmentResult.completed) return accumulatedText.trim();
    if (!addition.trim()) throw new Error(`لم يصل نص جديد أثناء الاستكمال (finishReason: ${segmentResult.finishReason || 'UNKNOWN'}).`);
    if (continuationCount >= maxContinuations) {
      const incompleteError: any = new Error(`لم تكتمل الإجابة بعد ${maxContinuations} محاولات استكمال؛ لم تصل علامة اكتمال المستند.`);
      incompleteError.status = 502;
      incompleteError.statusCode = 502;
      incompleteError.cause = lastError;
      throw incompleteError;
    }
    console.info('[counter-brief] continuing incomplete output', {
      finishReason: segmentResult.finishReason || 'UNKNOWN',
      generatedCharacters: accumulatedText.length,
      continuationCount: continuationCount + 1,
      providerModel: activePairLabel || 'unknown',
      changedConnection: Boolean(previousPair && activePair && previousPair !== activePair),
    });
    previousPair = activePair;
    continuationCount += 1;
  }

  const incompleteError: any = new Error('انتهى الوقت المتاح قبل اكتمال المستند القانوني.');
  incompleteError.status = 504;
  incompleteError.statusCode = 504;
  throw incompleteError;
}


/** Select relevant existing passages for drafting without inventing or paraphrasing facts. */
function compactDraftingSource(value: unknown, maxChars: number, label: string): string {
  const source = typeof value === 'string' ? value.trim() : '';
  if (!source) return '';
  if (source.length <= maxChars) return source;
  const blocks = source.split(/\n\s*\n|(?<=\n)(?=\S)/u)
    .map((text, index) => ({ text: text.trim(), index })).filter((item) => item.text);
  const critical = /(?:موكل|الموكل|مدعي|مدعى|خصم|طرف|صفة|طلب|دفع|واقعة|مستند|إقرار|تاريخ|جلسة|مبلغ|جنيه|قيمة|رقم\s*(?:الدعوى|القضية|الطعن)|طعن\s*رقم|المادة\s*\d|قانون\s*رقم|حكم\s*رقم|محكمة|إعلان|تسليم|سداد|عقد|إنذار|فسخ|تعويض|استئناف|نقض|تنفيذ|إثبات|رفض|قبول|بطلان|تعارض|تناقض)/iu;
  const numeric = /(?:\d{1,4}[\\/.-]\d{1,2}[\\/.-]\d{2,4}|\d[\d,،.]*\s*(?:جنيه|ج\.م|مليم|٪|%|يوم|شهر|سنة)|(?:قضية|دعوى|طعن|حكم|المادة)\s*(?:رقم)?\s*\d+)/iu;
  const ranked = blocks.map((item) => {
    let score = Math.min(item.text.length, 900) / 900;
    if (critical.test(item.text)) score += 4;
    if (numeric.test(item.text)) score += 3;
    if (/(?:الوقائع|الطلبات|الدفاع|الدفوع|المستندات|الحكم|المنطوق|المبالغ|التواريخ)/iu.test(item.text)) score += 2;
    if (item.index === 0) score += 1;
    return { ...item, score };
  }).sort((a, b) => b.score - a.score || a.index - b.index);
  const selected: typeof ranked = [];
  let used = 0;
  for (const item of ranked) {
    const remaining = maxChars - used;
    if (remaining <= 0) break;
    if (item.text.length <= remaining) {
      selected.push(item); used += item.text.length + 2;
    } else if (remaining >= 180) {
      let fragment = '';
      for (const sentence of item.text.split(/(?<=[.!؟؛])\s+/u)) {
        if (fragment.length + sentence.length + 1 > remaining) break;
        fragment += (fragment ? ' ' : '') + sentence;
      }
      if (fragment) { selected.push({ ...item, text: fragment }); used += fragment.length + 2; }
    }
  }
  selected.sort((a, b) => a.index - b.index);
  return `[مقتطف انتقائي من ${label}; تم حذف أجزاء بسبب حد السياق، فلا تفترض أن المقتطف يتضمن كل تفاصيل المصدر.\n\n${selected.map((item) => item.text).join('\n\n')}`;
}
export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }


  try {
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {}
    }
    const {
      courtType,
      circuit,
      briefType,
      judicialWorkType,
      customJudicialWorkType,
      effectiveWorkType,
      clientRole,
      clientName,
      opponentName,
      caseNumber,
      sessionDate,
      facts,
      defenses,
      requests,
      customInstructions,
      caseAnalysisContext,
      executionMode,
      executionReport,
      sourceDocumentType,
      mandatoryRequests,
      caseContext,
      vaultModelId,
      vaultModelTitle,
      vaultModelType,
      vaultModelContent,
      vaultUseMode,
      _resumePartialText,
    } = body || {};

    if (!facts || !facts.trim()) {
      return res.status(400).json({ error: 'يرجى كتابة وقائع الدعوى.' });
    }

    rateLimit(req, 'gemini-counter-brief', 8, 10 * 60 * 1000);
    await enforceAiCooldown(req);

    limitBodyString(facts, 900000, 'الوقائع');
    limitBodyString(caseAnalysisContext, 150000, 'سياق التحليل القانوني السابق');
    limitBodyString(vaultModelContent, 400000, 'النموذج المرجعي من الخزينة');
    if (typeof vaultModelContent !== 'string' || !vaultModelContent.trim() || typeof vaultModelId !== 'string' || !vaultModelId.trim()) {
      return res.status(400).json({ error: 'لم يصل النموذج الذي أكده المحامي من الخزينة؛ أوقفنا الصياغة حتى لا يتم إنشاء مستند بديل.' });
    }
    const normalizedVaultUseMode = ['exact', 'structure', 'style'].includes(String(vaultUseMode))
      ? String(vaultUseMode)
      : 'structure';
    const directExecution = executionMode === 'deconstruction-transfer';
    let draftingQuotaUntil: Record<string, number> = {};
    try {
      const parsed = typeof body?._draftingModelQuotaUntil === 'string'
        ? JSON.parse(body._draftingModelQuotaUntil)
        : body?._draftingModelQuotaUntil;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [model, until] of Object.entries(parsed)) {
          if (typeof until === 'number' && Number.isFinite(until)) draftingQuotaUntil[model.toLowerCase()] = until;
        }
      }
    } catch {}
    let draftingExcludedModels: string[] = [];
    try {
      const parsed = typeof body?._draftingExcludedModels === 'string'
        ? JSON.parse(body._draftingExcludedModels)
        : body?._draftingExcludedModels;
      if (Array.isArray(parsed)) draftingExcludedModels = parsed.filter((value: unknown): value is string => typeof value === 'string');
    } catch {}
    for (const model of draftingExcludedModels) {
      const normalized = model.toLowerCase();
      if (!draftingQuotaUntil[normalized]) draftingQuotaUntil[normalized] = Date.now() + 24 * 60 * 60 * 1000;
    }
    const activeDraftingExcludedModels = Object.entries(draftingQuotaUntil)
      .filter(([, until]) => until > Date.now())
      .map(([model]) => model);
    if (directExecution) {
      limitBodyString(executionReport, 260000, 'تقرير التفنيد المنقول للتنفيذ');
      limitBodyString(mandatoryRequests, 12000, 'الطلبات الإلزامية');
      limitBodyString(caseContext, 180000, 'بيانات ملف القضية المرتبطة بالتنفيذ');
      if (typeof executionReport !== 'string' || !executionReport.trim()) {
        return res.status(400).json({ error: 'لا يمكن تنفيذ الصياغة المباشرة دون تقرير التفنيد المنقول. أعد نقل النتيجة من التفنيد.' });
      }
    }
    // Free drafting keeps its independent legal-analysis stage. A transfer from
    // deconstruction skips this second analysis and uses the completed report.
    const legalDossier = directExecution ? '' : await prepareLegalIntelligenceReport(
      'صياغة المستند القضائي المطلوب من ملف القضية وبيانات المحامي',
      [
        { label: 'وقائع القضية', text: facts },
        ...(typeof defenses === 'string' && defenses.trim() ? [{ label: 'دفوع المحامي', text: defenses }] : []),
        ...(typeof requests === 'string' && requests.trim() ? [{ label: 'طلبات المحامي', text: requests }] : []),
        ...(typeof customInstructions === 'string' && customInstructions.trim() ? [{ label: 'تعليمات المحامي', text: customInstructions }] : []),
        ...(typeof caseAnalysisContext === 'string' && caseAnalysisContext.trim() ? [{ label: 'التحليل القانوني السابق', text: caseAnalysisContext }] : []),
        ...(typeof caseContext === 'string' && caseContext.trim() ? [{ label: 'ملف القضية والمستندات', text: caseContext }] : []),
      ],
    );

    const finalWorkType =
      (customJudicialWorkType && customJudicialWorkType.trim()) ||
      (effectiveWorkType && effectiveWorkType.trim()) ||
      (briefType && briefType.trim()) ||
      '';
    if (directExecution && !finalWorkType) {
      return res.status(400).json({ error: 'نوع المستند المطلوب غير محدد في عملية النقل من التفنيد؛ ارجع وحدده قبل التنفيذ.' });
    }
    const workTypeInstruction = finalWorkType
      ? `نوع المستند المطلوب من المحامي: ${finalWorkType}. التزم بهذا النوع.`
      : directExecution
        ? 'نوع المستند محدد في تقرير التفنيد؛ نفّذه كما ورد ولا تستبدله أو تعِد اختياره.'
        : 'نوع المستند غير محدد مسبقاً: حلل الوقائع والمرحلة والغرض وحدد النوع الأنسب، ولا تفترض تلقائياً أنها مذكرة دفاع. إذا لم تحدد طلبات إلزامية، استخلص الطلبات الضرورية التي تسندها الوقائع والقواعد القانونية والمرحلة، وافصل أي طلب غير محسوم بوصفه اقتراحاً يحتاج اعتماد المحامي.';

    // In direct execution mode, the deconstruction report is the decision record.
    // The execution stage formats and drafts; it does not repeat that analysis.
    const draftingFactsContext = directExecution ? facts : legalDossier;
    const draftingPriorAnalysisContext = directExecution ? String(executionReport || '') : '';
    const draftingDefensesContext = String(defenses || '');
    const draftingRequestsContext = String(requests || '');
    const draftingInstructionsContext = String(customInstructions || '');
    const draftingAnalysisDeadline = Date.now() + 270000;

    const legalResearch = !directExecution && /(?:بحث\s+(?:قانوني|عن|في)|تحقق\s+(?:من|من صحة)|مصادر\s+(?:رسمية|موثوقة)|أحكام\s+(?:النقض|الإدارية العليا)|المحكمة\s+الإدارية\s+العليا|رقم\s+طعن|رقم\s+الطعن|مبدأ\s+قضائي|سابقة\s+قضائية|نص\s+المادة|المادة\s+رقم|قانون\s+رقم|آخر\s+تعديل|أحدث\s+تعديل)/i.test([facts, defenses, requests, customInstructions].filter(Boolean).join(' '));

    const draftingOnlyInstruction = directExecution
      ? `[تنفيذ مباشر لتقرير التفنيد — دون إعادة تحليل] هذه المهمة هي المرحلة التنفيذية التالية مباشرة لتقرير التفنيد. التقرير المنقول هو سجل القرار والتحليل المعتمد لهذه المرحلة، وقد حسم بالفعل فهم المستند والوقائع والدفوع ونوع المستند المطلوب والاستراتيجية. لا تُعد تشغيل تحليل للمستند الأصلي، ولا تُعد تصنيف نوعه أو اختيار نوع مستند بديل، ولا تُخرج تقريراً جديداً أو استراتيجية بديلة. نفّذ المستند المحدد حصراً مستعيناً بالوقائع والدفوع والطلبات والبيانات المنقولة. يجوز فقط التحقق من الاتساق الداخلي ومنع إدراج معلومة متعارضة أو غير مسندة؛ ولا تعِد التفكير من البداية أو توسع النطاق.`
      : `[حدود مهمة الصياغة القانونية الحرة] هذه مهمة صياغة حرة مستقلة: حلل الوقائع والملف والمرحلة والغرض أولاً، وحدد النوع والطلبات الملائمة إذا لم يحددها المحامي، ثم أنشئ المستند المطلوب فقط. لا تنشئ تقرير تفنيد مستقلاً ولا ملخصاً يحل محل المستند.`;

    const legalReasoningProtocol = `[بروتوكول الاستدلال القانوني والتطبيق — إلزامي لكل دفع جوهري] لا تكتفِ بذكر القاعدة القانونية أو رقم المادة أو استخدام عبارات إنشائية مثل «استقر القانون» و«من المقرر» و«مما يتعين معه». لا يُعد الدفع مؤسساً قانوناً إلا إذا أوضحت في سياقه، بصورة مترابطة ومحددة: 1) المسألة القانونية محل البحث: ما السؤال القانوني المحدد الذي يتعين حسمه؟ 2) القاعدة القانونية: ما الحكم الذي يقرره النص أو المبدأ؟ اذكر التشريع ورقم المادة فقط إذا كانا محددين من مصدر متاح وموثوق في سياق المهمة. لا تخترع رقماً أو نصاً، ولا تعتبر نتيجة البحث الأولي وحدها إثباتاً لصحة النص. إذا تعذر التحقق، اشرح القاعدة بالقدر المتيقن وصرّح بأن رقم المادة أو النص يحتاج إلى تحقق. 3) شروط التطبيق: فكك القاعدة إلى شروطها وعناصرها القانونية اللازمة، ولا تختزلها في عنوان الدفع أو نتيجته. 4) تنزيل القاعدة على القضية: اربط كل شرط بواقعة محددة من ملف القضية، وبيّن مصدر الواقعة أو المستند الذي يسندها، وما الذي يثبته تحديداً وما لا يثبته. صنّف كل عنصر بوضوح: ثابت، مدعى به، مستنتج، أو غير متاح/يحتاج إلى إثبات. لا تستبدل غياب المستند بإثبات عدم وقوع الواقعة. 5) اختبار التطبيق والرد المقابل: افحص ما إذا كانت الشروط جميعاً متحققة، وما أقوى رد يمكن أن يتمسك به الخصم، وما أثر أي شرط غير ثابت أو واقعة ناقصة. لا تعرض دفعاً احتمالياً كأنه دفع ثابت. 6) النتيجة والأثر: استخلص النتيجة القانونية من تطبيق القاعدة على الوقائع وحدها، وحدد أثرها على طلب أو دفع الخصم تحديداً، ثم صِلها بالطلب القضائي الذي تسمح به طلبات المحامي والمرحلة الإجرائية. ضوابط الصياغة: - اجعل هذا الاستدلال ظاهراً داخل متن كل دفع جوهري، لا في قائمة شكلية منفصلة ولا في شرح عام لا يطبق على القضية. - لا تذكر مادة لمجرد إظهار كثرة الأسانيد؛ احذف كل مادة لا تضيف قاعدة لازمة للنتيجة أو لا تنطبق شروطها على الوقائع. - لا تستخدم القاعدة العامة «العقد شريعة المتعاقدين» وحدها لإثبات إخلال أو أحقية بالفسخ؛ حدّد الالتزام التعاقدي محل النزاع، ومصدره، ووقت استحقاقه، وما يثبت تنفيذه أو الإخلال به، والأثر القانوني لذلك. - لا تستنتج استحقاق الفسخ أو التعويض أو الدفع بعدم التنفيذ من مجرد سرد المادة؛ اشرح عناصر كل أثر قانوني وشروطه، وميّز بين شروط الفسخ وشروط التعويض والإعذار متى كانت ذات صلة. - عند عدم كفاية الوقائع أو الأدلة، صغ المسألة كاحتمال أو نقطة إثبات محددة، وبيّن ما يلزم لاستكمالها، ولا تملأ الفراغ باستنتاج إنشائي. - لا تكرر عبارات قانونية عامة في أكثر من موضع دون إضافة تطبيق أو أثر جديد. كل فقرة يجب أن تضيف قاعدة محددة أو واقعة مسندة أو تطبيقاً أو رداً أو نتيجة. - قبل إخراج المستند، راجع كل دفع جوهري واسأل: هل يستطيع القارئ تحديد القاعدة، وشروطها، والواقعة والدليل المقابل لكل شرط، ووجه انطباقها، والنتيجة؟ إذا كانت الإجابة لا، فأعد بناء الدفع أو احذفه إذا لم يسنده الملف.`; 

    const vaultAwareLegalReasoningProtocol = normalizedVaultUseMode === 'exact'
      ? '[الاستدلال في الوضع الحرفي] أنشئ مستنداً جديداً بالكامل للقضية الحالية. يجوز إنشاء الدفوع والحجج والطلبات التي تسندها وقائع القضية الحالية وتفويض المحامي؛ يُحظر نقل أي دفع أو حجة أو طلب أو واقعة موضوعية من النموذج القديم لمجرد ورودها فيه. استخدم النموذج حصراً مرجعاً لبنائه وتسلسله وديباجته وصيغ انتقاله وطريقته التعبيرية.'
      : normalizedVaultUseMode === 'structure'
        ? '[الاستدلال في الوضع البنائي والأسلوبي] استخلص خريطة بناء النموذج وتسلسل عرض الأفكار وطريقة افتتاح الفقرات والانتقال والشرح والتفنيد ومخاطبة المحكمة والانتقال للطلبات. أنشئ جميع الوقائع والدفوع والحجج والأسانيد والطلبات من القضية الحالية وحدها؛ لا تنقل مضموناً موضوعياً من النموذج القديم.'
        : '[الاستدلال مع بصمة الأسلوب] استخدم النموذج لاستخلاص اللغة والنبرة والإيقاع وطريقة تركيب الجمل والربط والتعبير فقط. لا تستعر هيكله أو ترتيب أقسامه، ولا تنقل منه أي مضمون موضوعي. ابنِ المستند من وقائع القضية الحالية وحدها.\\n' + legalReasoningProtocol;

    // The strategic assistant leads free drafting; a transfer already carries its decision in the report.
    const strategyContext = directExecution || normalizedVaultUseMode === 'exact' ? '' : `[المعاون القانوني الاستراتيجي — اقتراحات تحليلية مساعدة لا تملك تعديل النموذج المعتمد أو توسيع طلبات المحامي]\n${prepareLegalStrategy({ task: 'drafting', courtType, circuit, judicialWorkType: String(body?.effectiveWorkType || body?.judicialWorkType || body?.briefType || ''), clientRole, sessionDate, caseNumber, opponentName, facts, defenses, requests, customInstructions, priorAnalysis: caseAnalysisContext, }).context}`;

    const vaultModeRule = normalizedVaultUseMode === 'exact'
      ? 'وضع الاستخدام الحرفي: النموذج مرجع ملزم لهيكل المستند وتسلسل أقسامه وديباجته وطريقة افتتاح الفقرات والانتقال بينها وصيغ مخاطبة المحكمة وعرض الطلبات وبصمة المحامي التعبيرية. اكتب مستنداً جديداً بالكامل؛ لا تُبقِ أي واقعة أو اسم أو تاريخ أو رقم أو مستند أو دفع أو حجة أو طلب أو نتيجة تخص القضية القديمة. لا تستبدل أسماء القضية القديمة فقط، بل أعد إنشاء كل مضمون المستند من ملف القضية الحالية. احتفظ بالتعبيرات والصيغ العامة التي تمثل طريقة الكتابة فقط، لا الجمل الموضوعية التي تحمل وقائع أو حجج القضية القديمة. أنشئ الحجج والدفوع والطلبات الجديدة فقط بقدر ما تسنده القضية الحالية وتعليمات المحامي.'
      : normalizedVaultUseMode === 'structure'
        ? 'وضع الاستخدام البنائي والأسلوبي: حلل النموذج لاستخلاص خريطة هيكله وتسلسل عرضه، وكيف يفتتح المحامي الكلام، ويبني الفقرات، ويمهد للحجة، وينتقل بين الأفكار، ويشرح ويبين ويفند ويرد، ويخاطب المحكمة ويصل إلى الطلبات. استخدم هذه الخريطة وبصمة الكتابة لإنتاج مستند جديد للقضية الحالية، دون نسخ النص أو الجمل الموضوعية أو الدفوع أو الحجج أو الطلبات أو الوقائع من النموذج. أنشئ كل مضمون قانوني من وقائع ومستندات القضية الحالية وحدها؛ لا تفرض دفعاً أو قسماً لا يناسبها لمجرد وجوده في النموذج.'
        : 'وضع بصمة الأسلوب فقط: استخلص من النموذج اللغة والنبرة والإيقاع وطول الجمل وطريقة تركيبها والربط والانتقال والتعبير ومخاطبة المحكمة. لا تستخدم هيكله أو ترتيب أقسامه أو تسلسل حججه، ولا تنقل أي فقرة أو دفع أو حجة أو طلب أو واقعة منه. أنشئ هيكل ومضمون المستند من القضية الحالية وحدها.';
    const vaultModelInstruction = `[اختيار المحامي المعتمد من خزينة النماذج] عنوان النموذج: ${String(vaultModelTitle || 'نموذج محفوظ').trim()} | نوعه المسجل: ${String(vaultModelType || '').trim()} | معرّف النموذج: ${String(vaultModelId || '').trim()}. وضع الاستخدام الذي اختاره المحامي: ${normalizedVaultUseMode}. هذه هي النسخة المحددة والمؤكدة من المحامي، ولا يجوز استبدالها بنموذج آخر أو مصدر عام. ${vaultModeRule} [قاعدة منع انتقال محتوى القضية القديمة] النموذج القديم مرجع لطريقة الكتابة وفق الوضع المختار فقط، وليس مصدراً لوقائع أو أدلة أو دفوع أو حجج أو طلبات القضية الجديدة. أنشئ المستند من الصفر اعتماداً على ملف القضية الحالية والطلبات والتعليمات الحالية. لا تحتفظ بأي محتوى موضوعي خاص بالقضية القديمة، حتى لو بدا صالحاً أو قابلاً لإعادة الاستخدام. المسموح انتقاله هو خصائص الكتابة العامة التي حددها وضع الاستخدام: الهيكل/التسلسل/البصمة التعبيرية بحسب الوضع. لا تنقل فقرة موضوعية قديمة كما هي ولا تعِد صياغة دفع قديم ليبدو جديداً؛ استنبط كل حجة من الوقائع والأدلة الحالية. قبل الإخراج، اختبر كل اسم وواقعة وتاريخ ورقم ومستند ودفع وحجة وطلب: يجب أن يكون مصدره القضية الحالية أو تعليمات المحامي، لا النموذج القديم. إذا تعذر تحديد سند عنصر ما، لا تدرجه كحقيقة أو دفع ثابت، وانقله إلى مراجعة المحامي. [النص المرجعي لتحليل طريقة الكتابة فقط — لا يُنسخ مضمونه الموضوعي]\\n${String(vaultModelContent)}`;
    const modeSpecificFinalReview = normalizedVaultUseMode === 'exact'
      ? '[المراجعة النهائية للوضع الحرفي] يجب أن يكون الناتج مستنداً جديداً بالكامل، لا نسخة من القضية القديمة ولا مجرد استبدال أسماء وأرقام. حافظ بدقة على هيكل النموذج وتسلسل أقسامه وديباجته وطريقة افتتاحه وانتقالاته وصيغ مخاطبة المحكمة وطريقته التعبيرية العامة. احذف من الناتج كل مضمون موضوعي يخص القضية القديمة واستبدله بمضمون مستمد حصراً من القضية الحالية. لا تنقل دفعاً أو حجة أو طلباً قديماً لمجرد وجوده في النموذج؛ أنشئ ما يلائم القضية الحالية ويسنده ملفها. راجع عدم بقاء أسماء أو وقائع أو تواريخ أو أرقام أو طلبات أو فقرات موضوعية تخص القضية القديمة.'
      : normalizedVaultUseMode === 'structure'
        ? '[المراجعة النهائية للوضع البنائي والأسلوبي] تأكد أن المستند الجديد يعكس خريطة البناء وتسلسل العرض وطريقة افتتاح الكلام وبناء الفقرات والانتقال والشرح والتفنيد والرد ومخاطبة المحكمة والوصول للطلبات، مع كتابة جديدة غير منسوخة. يجب أن تكون جميع الوقائع والدفوع والحجج والأسانيد والطلبات مستمدة من القضية الحالية وحدها. لا تنقل مضموناً موضوعياً أو دفعاً أو حجة أو طلباً من النموذج القديم، ولا تفرض قسماً أو دفعاً لا يناسب القضية.'
        : '[المراجعة النهائية لبصمة الأسلوب] تأكد من قرب اللغة والنبرة والإيقاع وطريقة تركيب الجمل والربط والتعبير من النموذج، دون استعارة هيكله أو ترتيب أقسامه أو تسلسل حججه، ودون نقل أي مضمون موضوعي منه. يجب أن يكون الهيكل والمضمون والوقائع والدفوع والحجج والطلبات من القضية الحالية وحدها.';
    const finalDocumentQualityInstruction = modeSpecificFinalReview
      + ' [الفصل بين التحليل والمستند النهائي — إلزامي] أجرِ التحليل القانوني والتحقق من المصادر والنواقص قبل تحرير النص، لكن لا تعرض سلسلة التفكير الداخلية. اجعل توصية المحامي وملاحظات التحقق والمصادر والنواقص في قسم المراجعة المنفصل فقط، ولا تضعها داخل متن المستند النهائي. في المستند النهائي استخدم النبرة القضائية المصرية المناسبة للوضع المحدد. لا تضع عناوين بحثية أو تعليمية مثل «المسألة القانونية» أو «شروط التطبيق» أو «تنزيل القاعدة» أو «اختبار التطبيق» أو «النتيجة» لمجرد تنظيم التحليل؛ عبّر عن القاعدة وتطبيقها في فقرات قضائية مترابطة. لا تُدرج وسوماً مثل «يلزم التحقق» أو ملاحظات للمراجع أو روابط URL في متن المستند؛ انقل كل نقص في رقم مادة أو تكييف أو قيمة دعوى أو مستند أو مصدر إلى مراجعة المحامي. لا تحذف دفعاً أو واقعة أو طلباً صحيحاً من القضية الحالية لمجرد تنقية الأسلوب. أجرِ تدقيقاً أخيراً للإملاء والنحو وعلامات الترقيم وتوحيد أسماء الدفوع والأطراف ومطابقة الوقائع والطلبات والإحالات، دون اختلاق نص أو مادة أو حكم أو مصدر. إذا لم يمكن التحقق من معلومة قانونية فلا تجزم بها ولا تضع رقماً تخمينياً؛ أظهر النقص في مراجعة المحامي. اجعل مقدمة المستند موجزة وتحيل إلى الصحيفة والمستندات ذات الصلة عند توافرها.';

    const prompt = `[تعليمات الاستخدام المعتمدة من المحامي لها الأولوية على جميع التعليمات العامة التالية] ${vaultModelInstruction} ${strategyContext} [مهمة الصياغة القانونية] اكتب بالعربية القانونية المصرية فقط، ولا تضع كلمات إنجليزية لوصف التنسيق. التزم بنوع المستند الذي حدده المحامي؛ لا تفترض تلقائياً أنه مذكرة دفاع. إذا لم يحدد النوع، استنتج الأنسب من الغرض والمرحلة والوقائع، ونبّه إذا تعذر الحسم. [بيانات المهمة] ${workTypeInstruction} ${draftingOnlyInstruction} [وضع التنفيذ]: ${directExecution ? 'تنفيذ تقرير تفنيد سابق — لا تحليل جديد' : 'صياغة حرة تتضمن التحليل القانوني'} [نوع المستند الأصلي المقدم للفحص]: ${String(sourceDocumentType || '').trim() || 'غير محدد'} [الطلبات الإلزامية التي قررها المحامي — تحفظ كما هي]: ${String(mandatoryRequests || '').trim() || 'لم يحدد المحامي طلبات إلزامية'} ${directExecution && typeof caseContext === 'string' && caseContext.trim() ? `[بيانات ومواد ملف القضية — مرجع واقعي تكميلي لا يغير قرار التفنيد أو نوع المستند] ${caseContext} استخدم هذه البيانات للتحقق من الاتساق واستكمال التفاصيل ذات الصلة فقط. عند التعارض، لا تختلق حلاً ولا تغيّر نوع المستند أو الاستراتيجية؛ بيّن موضع التعارض داخل المستند عند لزومه.` : ''} المحكمة: ${courtType || 'المحكمة المختصة'} | الدائرة: ${circuit || ''} الموكل وصفته: ${clientName || 'غير محدد'} — ${clientRole || 'الصفة تحتاج تحديداً إذا لم تحسمها الوقائع'} الخصم: ${opponentName || 'غير محدد'} | رقم الدعوى: ${caseNumber || ''} | الجلسة: ${sessionDate || ''} [وقائع القضية وسجل الأدلة الكامل] ${draftingFactsContext} [دفوع المحامي] ${draftingDefensesContext || 'لم تُدخل دفوع محددة.'} [طلبات المحامي — التزم بها دون إضافة أو حذف أو توسيع] ${draftingRequestsContext || (directExecution ? 'راجع الطلبات المقترحة والمنقولة في تقرير التفنيد، ولا تنشئ طلباً غير مسنود.' : 'لم يحدد المحامي طلبات إلزامية؛ استخلص الطلبات القانونية الضرورية التي تسمح بها الوقائع والمرحلة، وميّز الطلب المقترح الذي يحتاج اعتماد المحامي.')} [تعليمات المحامي الإضافية] ${draftingInstructionsContext || 'لا توجد.'} ${draftingPriorAnalysisContext ? (directExecution ? `[تقرير التفنيد — مرجع التنفيذ الحاكم] ${draftingPriorAnalysisContext} هذا التقرير هو مصدر القرار الذي يجب تنفيذه. لا تعِد إنتاجه ولا تستبدل الاستراتيجية أو نوع المستند الذي حدده. حافظ على فصله بين الثابت والادعاء والاستنتاج وما يحتاج تحققاً.` : `[تحليل سابق مرتبط بالقضية] ${draftingPriorAnalysisContext} طابقه مع الوقائع الحالية، ولا تنقل منه معلومة أو دفعاً أو طلباً دون التحقق من سنده، وقدّم البيانات الحالية عند التعارض.`) : ''}  [منهج التنفيذ] ${directExecution ? 'نفّذ نوع المستند والاستراتيجية والدفوع والطلبات التي حسمها تقرير التفنيد. لا تعد اختيار النوع أو تغيير الاستراتيجية أو فتح تحليل مستقل. حافظ على الوقائع والطلبات كما نُقلت دون إعادة تحليل.' : 'حلل ملف القضية والمرحلة والغرض، واختر نوع المستند وهيكله والطلبات الملائمة إذا لم يحددها المحامي. التزم بوقائع القضية والطلبات المفوضة دون إسقاط أو إضافة غير مسندة.'} ${vaultAwareLegalReasoningProtocol} ${finalDocumentQualityInstruction} [تنسيق الإخراج] ${directExecution ? 'أخرج خلاصة تنفيذية قصيرة مستمدة من تقرير التفنيد فقط بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]]، دون إعادة تحليل أو اقتراح بديل، ثم أخرج المستند المطلوب وحده بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]].' : 'أخرج أولاً توصية مهنية موجزة بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]] تتضمن الإجراء الأنسب وسببه والنقطة الحاسمة والمخاطر والخطوة التالية، دون كشف التفكير الداخلي. ثم أخرج المستند وحده بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]].'} ابدأ المستند مباشرة بعنوانه أو ديباجته القانونية اللازمة، دون ترويسة مكتب أو اسم محامٍ أو عنوان أو هاتف أو شعار أو بيانات اتصال، ودون تكرار بيانات المحامي. لا تخلط التوصية بمتن المستند. اجعل كل فكرة في فقرة مستقلة، وافصل بين الفقرات بسطر فارغ واحد فقط عند الحاجة، ولا تكدّس الفقرات ولا تضف أسطراً فارغة متتابعة أو مسافات شكلية عشوائية. حافظ على فواصل الأسطر المقصودة داخل العناوين والقوائم. أكمل جميع أقسام نوع المستند والطلبات والخاتمة اللازمة، ولا تتوقف عند منتصفه.`;

    const continuationContext = [
      '[سياق استكمال مضغوط — لا تعِد إرسال المستندات أو النصوص الخام]',
      vaultAwareLegalReasoningProtocol,
      finalDocumentQualityInstruction,
      vaultModelInstruction,
      `وضع استخدام النموذج المعتمد: ${normalizedVaultUseMode}. لا تستبدل النموذج عند الاستكمال، وطبّق قواعد الحفاظ عليه نفسها.`,
      strategyContext,
      workTypeInstruction,
      draftingOnlyInstruction,
      directExecution ? String(executionReport || '') : '',
      `المحكمة: ${courtType || ''}؛ الدائرة: ${circuit || ''}؛ الموكل: ${clientName || ''}؛ الصفة: ${clientRole || ''}؛ الخصم: ${opponentName || ''}؛ رقم الدعوى: ${caseNumber || ''}؛ الجلسة: ${sessionDate || ''}`,
      draftingFactsContext,
      draftingRequestsContext ? `[طلبات المحامي]\n${draftingRequestsContext}` : '',
      draftingDefensesContext ? `[دفوع المحامي]\n${draftingDefensesContext}` : '',
      draftingInstructionsContext ? `[تعليمات المحامي]\n${draftingInstructionsContext}` : '',

      'استكمل من آخر موضع في النص السابق. لا تكرر النص المكتمل، ولا تضف وقائع أو طلبات أو أسانيد غير واردة.'
    ].filter(Boolean).join('\n\n');

    if (body?.stream === true) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      // Keep the Vercel stream active while Gemini prepares its first token.
      // Otherwise a slow first token can surface in the browser as
      // "Failed to fetch" when the upstream connection is terminated.
      res.write(JSON.stringify({ type: 'start' }) + '\n');
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) {
          res.write(JSON.stringify({ type: 'keepalive' }) + '\n');
        }
      }, 5000);

      let streamedAny = false;
      const writeChunk = (text: string) => {
        if (text) {
          streamedAny = true;
          res.write(JSON.stringify({ type: 'chunk', text }) + '\n');
        }
      };
      try {
        // Forward actual model chunks as they arrive. The generator keeps
        // handling continuation internally while the client sees live output.
        await generateDeepLegalResponse(prompt, writeChunk, { legalResearch, resumeText: typeof _resumePartialText === 'string' ? _resumePartialText : '', continuationContext, deadlineAt: draftingAnalysisDeadline, onConnection: typeof body?._onGeminiConnection === 'function' ? body._onGeminiConnection : undefined, excludedModels: activeDraftingExcludedModels });
        if (!streamedAny) throw new Error('لم تُنتج خدمة الذكاء الاصطناعي نتيجة صالحة.');
        await consumeOperation(req, 'gemini-operation');
        res.write(JSON.stringify({ type: 'done' }) + '\n');
        return res.end();
      } catch (streamErr: any) {
        if (!res.writableEnded) {
          res.write(JSON.stringify({ type: 'error', error: streamErr?.message || 'فشلت الاستجابة المتدفقة.' }) + '\n');
          return res.end();
        }
        return;
      } finally {
        clearInterval(heartbeat);
      }
    }

    const resultText = await generateDeepLegalResponse(prompt, undefined, { legalResearch, resumeText: typeof _resumePartialText === 'string' ? _resumePartialText : '', continuationContext, deadlineAt: draftingAnalysisDeadline, onConnection: typeof body?._onGeminiConnection === 'function' ? body._onGeminiConnection : undefined, excludedModels: activeDraftingExcludedModels });
    if (!resultText.trim()) throw new Error('لم تُنتج خدمة الذكاء الاصطناعي نتيجة صالحة.');
    const usage = await consumeOperation(req, 'gemini-operation');
    return res.json({ result: resultText, remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
  } catch (err: any) {
    console.error('Error in /api/gemini/counter-brief:', err);
    const statusCode = Number(err?.statusCode);
    const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600
      ? statusCode
      : 500;
    if (!res.headersSent) {
      if (err?.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
      return res.status(status).json({ error: err.message || 'فشلت الصياغة.' });
    }
    if (!res.writableEnded) {
      res.write(JSON.stringify({ type: 'error', error: err.message || 'فشلت الصياغة.' }) + '\n');
      return res.end();
    }
  }
}
