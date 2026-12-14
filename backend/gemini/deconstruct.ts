import { generateDeepLegalResponse } from './counter-brief.ts';

import { enforceAiCooldown, consumeOperation } from '../auth.ts';
import { rateLimit, limitBodyString } from '../security.ts';
import { prepareLegalStrategy } from './legal-strategy.ts';
import { prepareLegalIntelligenceReport } from './legal-intelligence.ts';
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
    const isDrafting = body?.taskMode === 'drafting';
    const taskWorkerDeadlineAt = Number(body?._workerDeadlineAt || 0);
    const taskStartedAt = Date.now();
    const generationDeadlineAt = Number.isFinite(taskWorkerDeadlineAt) && taskWorkerDeadlineAt > taskStartedAt
      ? Math.min(taskStartedAt + 270000, taskWorkerDeadlineAt - (body?.taskMode === 'reply' ? 90000 : 15000))
      : undefined;
    const {
      taskMode,
      facts,
      defenses,
      requests,
      customInstructions,
      caseAnalysisContext,
      circuit,
      briefType,
      customJudicialWorkType,
      effectiveWorkType,
      clientRole,
      clientName,
      opponentName,
      caseNumber,
      sessionDate,
      opponentBriefText,
      courtType,
      caseNature,
      judicialWorkType,
      ourPosition,
      additionalFacts,
      vaultContext,
      caseContext,
    } = body || {};

    const taskInputText = isDrafting ? facts : opponentBriefText;
    if (typeof taskInputText !== 'string' || !taskInputText.trim()) {
      return res.status(400).json({ error: isDrafting ? 'يرجى كتابة وقائع العمل القانوني المطلوب صياغته.' : 'يرجى تقديم نص مذكرة الخصم.' });
    }
    const hasActualLawyerReference = typeof vaultContext === 'string'
      && vaultContext.includes('[النموذج المرجعي المختار')
      && vaultContext.includes('[بصمة أسلوب المحامي — مرجع فعلي');
    // Deconstruction is independent from the lawyer vault. Drafting can proceed
    // with the professional default when no actual reference model is available.

    rateLimit(req, 'gemini-deconstruct', 8, 10 * 60 * 1000);
    await enforceAiCooldown(req);

    limitBodyString(taskInputText, 900000, isDrafting ? 'وقائع الصياغة' : 'مذكرة الخصم');
    limitBodyString(vaultContext, 30000, 'سياق الخزانة');
    // لا نفرض سقفاً محلياً قدره 900 ألف حرف على ملف القضية؛
    // حد جسم الطلب العام مضبوط بالفعل عند 50MB في api/index.ts.
    // نتحقق من بنية JSON فقط ونحتفظ بكامل محتوى الملف دون قص أو إسقاط.
    limitBodyString(caseAnalysisContext, 150000, 'سياق التحليل القانوني السابق');
    let caseContextText = '';
    if (typeof caseContext === 'string' && caseContext.trim()) {
      let parsedCaseContext: any;
      try {
        parsedCaseContext = JSON.parse(caseContext);
      } catch {
        return res.status(400).json({
          error: 'تعذر قراءة ملف القضية: بيانات JSON غير مكتملة أو غير سليمة. لم يتم حذف أي جزء من الملف.',
          errorCode: 'INVALID_CASE_CONTEXT_JSON',
        });
      }
      if (!parsedCaseContext || typeof parsedCaseContext !== 'object' || Array.isArray(parsedCaseContext)) {
        return res.status(400).json({
          error: 'تركيب ملف القضية غير صحيح؛ المتوقع كائن بيانات للقضية.',
          errorCode: 'INVALID_CASE_CONTEXT_SHAPE',
        });
      }
      caseContextText = JSON.stringify(parsedCaseContext);
    }

    const legalIntelligenceReport = isDrafting ? '' : await prepareLegalIntelligenceReport(
      isDrafting ? 'صياغة المستند القضائي من الوقائع وطلبات المحامي' : (taskMode === 'reply' ? 'إعداد رد قضائي على مستند الخصم' : 'تفنيد وتحليل مستند الخصم وربطه بملف القضية'),
      [
        { label: isDrafting ? 'وقائع الصياغة' : 'مذكرة الخصم', text: isDrafting ? facts : opponentBriefText },
        ...(typeof additionalFacts === 'string' && additionalFacts.trim() ? [{ label: 'وقائع وأدلة إضافية', text: additionalFacts }] : []),
        ...(caseContextText ? [{ label: 'ملف القضية والمستندات المرتبطة', text: caseContextText }] : []),
        ...(typeof caseAnalysisContext === 'string' && caseAnalysisContext.trim() ? [{ label: 'التحليل القانوني السابق', text: caseAnalysisContext }] : []),
        ...(typeof defenses === 'string' && defenses.trim() ? [{ label: 'دفوع المحامي', text: defenses }] : []),
        ...(typeof requests === 'string' && requests.trim() ? [{ label: 'طلبات المحامي', text: requests }] : []),
        ...(typeof customInstructions === 'string' && customInstructions.trim() ? [{ label: 'تعليمات المحامي', text: customInstructions }] : []),
        ...(isDrafting && typeof vaultContext === 'string' && vaultContext.trim() ? [{ label: 'خزانة المحامي — بصمة أسلوب فقط', text: vaultContext }] : []),
      ],
    );

    const legalStrategy = prepareLegalStrategy({
      task: isDrafting ? 'drafting' : 'deconstruct',
      courtType,
      circuit,
      caseNature,
      judicialWorkType: customJudicialWorkType || effectiveWorkType || judicialWorkType || briefType,
      clientRole,
      sessionDate,
      caseNumber,
      facts: isDrafting ? facts : additionalFacts,
      opponentBriefText: isDrafting ? '' : opponentBriefText,
      defenses,
      requests,
      customInstructions,
      priorAnalysis: caseAnalysisContext,
      opponentName,
    });

    const requestedWorkType = String(customJudicialWorkType || effectiveWorkType || judicialWorkType || briefType || '').trim();
    const workTypeInstruction =
      requestedWorkType && requestedWorkType !== '__smart__'
        ? `- نوع العمل القضائي الذي حدده المحامي صراحةً: "${requestedWorkType}". التزم به ولا تستبدله، مع تنبيهه إذا ظهر تعارض قانوني أو إجرائي جوهري.`
        : '- لا تفترض نوعاً مسبقاً للعمل القضائي. شخّص القضية وموقف الموكل ومرحلة الإجراءات أولاً، ثم حدد الإجراء الأنسب. لا تجعل المذكرة أو أي مستند آخر اختياراً افتراضياً. قد تكون الخطوة الصحيحة إجراءً إجرائياً أو طلباً أو استكمال مستندات أو عدم إعداد مستند حالياً؛ اشرح السبب. لا تُنشئ مستنداً إلا إذا كان لازماً ومناسباً لما كشفه التشخيص.';

    const taskModeInstruction = taskMode === 'reply'
      ? 'مهمة الرد على المستندات فقط: افحص المستند والسياق بالقدر اللازم ثم اكتب الرد القضائي الكامل المناسب بصيغة مستند جاهز للمراجعة، دون إخراج تقرير تفنيد مطول أو أقسام تحليل منفصلة. اربط الرد بالوقائع والأدلة المتاحة ولا تضف طلبات أو دفوعاً غير مسندة.'
      : 'مهمة التفنيد: أخرج تقرير التفنيد والتحليل الشامل، ثم حدد الإجراء أو العمل القضائي الأنسب بناءً على التشخيص. أعد المستند المناسب فقط إذا كان التشخيص يقتضي إعداده، ولا تفترض أن المطلوب مذكرة أو أن وجود مستند ختامي أمر لازم.';

    const requestBoundaryInstruction = typeof requests === 'string' && requests.trim()
      ? `\n[طلبات المحامي — تعليمات ملزمة لا يجوز توسيعها]\n${requests.trim()}\nانقل هذه الطلبات كما هي إلى حزمة التنفيذ، ولا تضف إليها أو تستبدلها أو توسع نطاقها. ميّزها عن أي توصية قانونية أخرى، ولا تنشئ طلباً احتياطياً أو تابعاً لم يطلبه المحامي.`
      : '\n[طلبات المحامي] لم يحدد المحامي طلبات بعينها. حدّد أنت الطلبات التي تسندها الأوراق والمصلحة القانونية فقط، وضعها في حقل الطلبات المقترحة بحزمة التنفيذ. لا تضف طلباً لا يسنده الملف.';
    const deconstructPrompt = `[المعاون القانوني الاستراتيجي — ملف القرار]:\n${legalStrategy.context}\n[نوع المهمة: ${taskMode === 'reply' ? 'الرد على المستندات' : 'التفنيد'}]: ${taskModeInstruction}\n[مهمة تفكيك المستند وإعداد الرد القانوني المناسب — فحص شامل]: ${workTypeInstruction} ${courtType ? `- المحكمة: ${courtType}` : ''} ${caseNature ? `- طبيعة الدعوى: ${caseNature}` : ''} ${ourPosition ? `- موقفنا: ${ourPosition}` : ''} ${additionalFacts ? `- وقائع وأدلة إضافية لصالحنا: ${additionalFacts}` : ''} ${requestBoundaryInstruction} ${caseContextText ? `\n[ملف القضية النشط — بيانات ومواد ومستندات وتحليلات سابقة]:\n${caseContextText}\nاربط كل ادعاء في مذكرة الخصم بالوقائع والمستندات ذات الصلة في هذا الملف. ميّز الثابت عن الاستنتاج وما يحتاج تحققاً، ولا تفترض أن غياب معلومة يثبت عدم وجودها.` : ''}  ======================================== نص مذكرة الخصم المراد تفكيكها بالكامل: ======================================== ${opponentBriefText} ======================================== نفّذ أولاً فحصاً داخلياً كاملاً ثم أخرج النتيجة مباشرة. اللغة الإلزامية للإخراج هي العربية الفصحى القانونية فقط؛ لا تستخدم الصينية أو اليابانية أو الكورية أو أي أحرف غير عربية إلا الأرقام والاختصارات الأجنبية التي تظهر في المستند الأصلي عند الضرورة. حافظ على النص العربي المقدم كما هو ولا تحوّله إلى لغة أخرى. بعد الخلاصة مباشرة اكتب سطراً واضحاً بعنوان «نوع العمل القضائي المقابل المقترح:» ثم اذكر نوع المستند الذي ينبغي صياغته بناءً على الفحص. إذا حدد المحامي نوعاً صراحةً فاذكره كما هو والتزم به. يجب أن تظل «طبيعة الدعوى» منفصلة عن «نوع المستند المقابل». يجب أن تكون أول فقرة بعنوان «خلاصة الرأي القانوني» وألا تتجاوز خمسة أسطر، وتلخص النتيجة القانونية العملية في القضية بوضوح وعقلانية. بعد الخلاصة أكمل التقرير التفصيلي كاملاً دون اختصار. ابدأ في صلب الموضوع دون تحية أو تعريف بنفسك أو عبارات تمهيدية، ولا تضع خاتمة إنشائية أو عبارات وداع. لا تجعل «الأسانيد القانونية» عنواناً مستقلاً؛ أدخل القواعد والمواد والمبادئ القانونية داخل التحليل والرد في مواضعها الطبيعية. لا تستخدم لغة اختصامية أو هجومية، ووازن بين قوة موقف الموكل وقوة موقف الخصم. ثم يتضمن التقرير، بحسب ما ينطبق: 1- ملخص القضية ومحل النزاع والطلبات الفعلية. 2- تفكيك ادعاءات الخصم نقطة نقطة، مع سند كل ادعاء ومدى ثبوته. 3- مقارنة أقوال الخصم بالمستندات والوقائع والتواريخ وكشف التناقضات. 4- أخطاء أو سوء تطبيق القانون، مع عدم ذكر نص أو حكم غير متحقق منه. 5- قصور الإثبات ونقاط الضعف في حجية أو دلالة المستندات، مع التمييز بين العيب الثابت والاحتمال الذي يحتاج تحققاً. 6- الدفوع الشكلية والإجرائية والموضوعية المحتملة متى كانت مرتبطة. 7- نقاط القوة والضعف لدى موكلنا ولدى الخصم. 8- الثغرات الخفية أو النقاط التي قد يغفلها القارئ السريع. 9- ترتيب أقوى الردود والدفاعات حسب الأثر والأولوية، مع ذكر المستند أو الواقعة التي تدعم كل رد. 10- النقاط التي تحتاج مستنداً أو معلومة إضافية قبل الجزم. 11- استراتيجية الرد النهائية. 12- [الإجراء أو العمل القضائي الأنسب]: حدّد الإجراء الذي تقتضيه مصلحة الموكل ومرحلة القضية. إذا كان يلزم مستند، اذكر نوعه وسبب ملاءمته ثم أعده كاملاً بأسلوب المحامي في الخزانة دون استيراد وقائع من النموذج الاسترشادي. إذا لم يكن إعداد مستند هو الخطوة الصحيحة حالياً، فلا تنشئ مذكرة أو مستنداً بديلاً؛ اذكر الإجراء العملي الصحيح والمعلومات أو المستندات اللازمة لاستكماله. لا تكتب متن المستند القضائي النهائي في مرحلة التفنيد؛ اكتفِ بتحديد نوع المستند المناسب وبيان الاستراتيجية والدفوع والأسانيد والطلبات وتعليمات الصياغة وما يجب إدراجه أو استبعاده، مع تحديد النواقص التي يلزم استيفاؤها. قبل اعتماد أي رد، أنشئ لكل ادعاء جوهري في مذكرة الخصم رابطة واضحة بين: نص الادعاء أو معناه، والمستند أو الواقعة التي يستند إليها، وما يثبته الدليل فعلاً وما لا يثبته، ووجه القصور أو التناقض إن كان ثابتاً، ثم الرد القانوني المقترح والدليل الذي يسنده. ميّز صراحةً بين العيب الثابت والاحتمال الذي يحتاج فحص أصل المستند أو مستنداً مكملاً؛ لا تصف مستنداً بالتزوير أو البطلان أو عدم الحجية دون أساس ظاهر. قيود صارمة على الدفوع والأخطاء والثغرات: لا تذكر أي دفع أو ثغرة أو خطأ إجرائي/موضوعي على أنه قائم إلا إذا استند إلى واقعة محددة أو مستند مرفق فعلاً في سياق القضية الحالية، مع بيان موضعه أو تاريخه أو نصه كلما كان ذلك متاحاً، وشرح ما الذي يثبته تحديداً وأثره القانوني. اربط كل نقطة بهذه السلسلة: (الواقعة أو النص المستندي المحدد) ← (وجه المخالفة أو التناقض) ← (الأثر القانوني) ← (الرد أو الدفع المدعوم). لا تدرج دفوعاً نمطية لمجرد أنها شائعة؛ فلا تفترض عدم الاختصاص أو عدم القبول أو فوات ميعاد أو بطلان إعلان أو انعدام صفة/مصلحة أو تزويراً أو بطلان مستند إلا إذا كانت الأوراق تتضمن دليلاً محدداً يسند ذلك. لا تعتبر عدم إرفاق مستند دليلاً قاطعاً على عدم وجوده، ولا تحوّل احتمالاً أو سؤال تحقق إلى دفع ثابت. راجع التواريخ والأرقام وتسلسل الإجراءات ومواعيدها والمقارنة بين أقوال الأطراف والمستندات، لكن لا تقرر خطأً زمنياً أو إجرائياً دون بيانات كافية وقاعدة قانونية يمكن التحقق منها؛ وإلا صنّفه بوضوح كنقطة تحتاج تحققاً ولا تقدمه كدفع. ميّز بين (ثابت من الأوراق)، و(استنتاج تدعمه قرائن محددة)، و(نقطة تحتاج مستنداً أو تحققاً)، واستبعد أي نقطة لا يسندها دليل فعلي. إذا لم تجد دفوعاً جوهرية إضافية قوية ومدعومة بالأوراق، اكتب حرفياً: «لا توجد دفوع جوهرية إضافية بناءً على الأوراق المتاحة». لا تنشئ دفوعاً لإكمال القائمة أو لإرضاء المستخدم؛ الدقة والامتناع عن التخمين أهم من عدد الدفوع. لا تكتفِ بالتلخيص ولا تعتبر المهمة مكتملة قبل مراجعة شاملة للملف والنتيجة. تنسيق إخراج إلزامي: أخرج أولاً توصية مهنية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]] تتضمن الإجراء الأنسب وسببه وأهم نقطة تركيز والمخاطر أو المعلومات الناقصة والخطوة التالية، دون عرض سلسلة التفكير الداخلية. ثم أخرج تقرير التفكيك والتوصية بالإجراء القضائي كاملاً بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. يجب أن تبقى التوصية خارج التقرير والمذكرة المقابلة، ولا تكرر العلامات داخل النص.`;

    const finalWorkType = String(customJudicialWorkType || effectiveWorkType || judicialWorkType || briefType || '').trim();
    const draftingPrompt = isDrafting ? `[مهمة الصياغة القانونية المستقلة]
[ملف القرار الاستراتيجي]
${legalStrategy.context}

اكتب المستند القضائي المطلوب كاملاً بالعربية القانونية المصرية، وفق نوع العمل المحدد ومرحلة الدعوى والوقائع والطلبات. لا تفترض تلقائياً أنه مذكرة دفاع. إذا حدد المحامي نوع المستند فالتزم به ولا تستبدله.

[نوع المستند المطلوب]
${finalWorkType || 'لم يحدد نوعاً بعينه؛ استنتج النوع الأنسب من الوقائع والطلبات والمرحلة دون افتراض غير مسند.'}

[بيانات القضية]
المحكمة: ${courtType || ''} | الدائرة: ${circuit || ''}
الموكل وصفته: ${clientName || ''} — ${clientRole || ''}
الخصم: ${opponentName || ''} | رقم الدعوى: ${caseNumber || ''} | الجلسة: ${sessionDate || ''}

[الوقائع والمستندات]
${facts || ''}

[دفوع المحامي]
${defenses || 'لم يحدد المحامي دفوعاً مستقلة.'}

[طلبات المحامي — التزم بها دون إضافة أو حذف أو توسيع]
${requests || 'لم يحدد المحامي طلبات صراحةً؛ لا تفترض تفويضاً مفتوحاً.'}

[تعليمات المحامي]
${customInstructions || 'لا توجد تعليمات إضافية.'}

[تحليل سابق مرتبط بالقضية]
${caseAnalysisContext || ''}
طابق التحليل السابق مع الوقائع الحالية، ولا تنقل استنتاجاً أو دفعاً دون سند.

[ملف القضية المنظم]
${caseContextText || ''}

[خزانة المحامي — بصمة أسلوب وبنية فقط]
${vaultContext || ''}
استخلص أسلوب المحامي وبنية المستند دون نقل أي وقائع أو أسماء أو تواريخ أو أرقام أو طلبات أو دفوع خاصة بالنموذج.

[ضوابط الصياغة]
- اكتب المستند كاملاً، لا تقريراً عاماً ولا ملخصاً ولا خطة فقط.
- ابدأ مباشرة بديباجة المستند المناسبة، دون تحية أو مقدمة محادثية. لا تنشئ تقرير تفنيد أو تقرير تحليل أو ملخصاً تحليلياً مستقلاً؛ المطلوب هو المستند القضائي المحدد فقط.
- اربط كل حجة بالواقعة والدليل والقاعدة القانونية والتطبيق والنتيجة.
- لا تختلق مواد قانونية أو أحكاماً أو أرقام طعون أو تواريخ أو مستندات. إذا لم يكن السند متحققاً، صغ القاعدة دون رقم أو اذكر ضرورة التحقق.
- التزم بالطلبات التي حددها المحامي ولا تضف طلباً قضائياً جديداً.
- لا تنقل وقائع من الخزانة. نوع المستند وأصوله القانونية ووقائع القضية الحالية هي التي تحدد بنيته.
- لا تكشف التفكير الداخلي ولا تضع خاتمة إنشائية.

[تنسيق الإخراج]
أخرج توصية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]]، ثم المستند كاملاً وحده بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. لا تخلط التوصية بمتن المستند.` : '';
    const prompt = isDrafting
      ? draftingPrompt
      : deconstructPrompt.replace(opponentBriefText, () => legalIntelligenceReport).replace(caseContextText, '');

    const transferOutputInstruction = `[حقول النقل المنظمة من التفنيد إلى الصياغة — هذه حزمة تكليف تنفيذية ملزمة، وليست ملخصاً. أخرج جميع الحقول بعد التقرير داخل العلامات المحددة، ولا تكتب متن المستند النهائي هنا]
1) الوقائع والتسلسل الزمني والأطراف والصفات والأرقام والمستندات. افصل الثابت عن ادعاء الخصم والاستنتاج وما يحتاج إلى تحقق، مع الحفاظ على الوقائع الجوهرية ومصدر كل معلومة.
[[AMIN_TRANSFER_FACTS]]
اكتب سجل الوقائع الكامل اللازم لبناء المستند، مع التسلسل الزمني ونسبة كل ادعاء إلى قائله وبيان مصدره وما لم يثبت.
[[/AMIN_TRANSFER_FACTS]]
2) موضوع النزاع والدفوع وأسانيدها الواقعية والقانونية. لكل دفع اذكر الواقعة أو المستند المحدد، وحدود دلالته، والقاعدة القانونية التي انتهى إليها التفنيد، وكيفية عرضها وتطبيقها في المستند، والرد المتوقع ومخاطره.
[[AMIN_TRANSFER_DEFENSES]]
اكتب تعليمات الصياغة التفصيلية والدفوع المرتبة وأسانيدها وتطبيقها وحدودها، دون إعادة طباعة تقرير التفنيد.
[[/AMIN_TRANSFER_DEFENSES]]
3) نوع المستند القضائي المحدد بذاته. لا تخلط بين طبيعة الدعوى ونوع العمل المطلوب. يجب أن تميّز بين مذكرة وصحيفة دعوى وصحيفة استئناف وأسباب استئناف وصحيفة طعن بالنقض وحافظة مستندات ومرافعة شفوية ومرافعة جنائية شفوية أو غير ذلك وفق ما تسنده الأوراق والمرحلة.
[[AMIN_TRANSFER_DOCUMENT_TYPE]]
اكتب نوع المستند المحدد فقط، بما في ذلك كونه مرافعة شفوية أو جنائية إن كان ذلك هو المطلوب.
[[/AMIN_TRANSFER_DOCUMENT_TYPE]]
4) الطلبات: إذا أدخل المحامي طلبات صريحة، أعد إنتاج نصه كما هو حرفياً دون إضافة أو حذف أو تعديل أو توسيع؛ أي ملاحظة عن طلب آخر تكون في التقرير فقط ولا تدخل في هذا الحقل. وإذا لم يدخل المحامي طلبات، اكتب فقط الطلبات التي يوصي بها التفنيد ويسندها الملف، مع فصل الأصلي والاحتياطي والتابع عند وجود سند لكل منها. لا تقترح طلباً لا تدعمه الأوراق.
[[AMIN_TRANSFER_REQUESTS]]
ضع هنا نص الطلبات وحده دون مقدمة أو شرح أو تعليق أو تسمية مصدرها؛ إذا كانت طلبات محامي فانسخها حرفياً، وإذا لم توجد فاكتب قائمة الطلبات التي أوصى بها التفنيد فقط. مصدر الطلبات (المحامي أو التفنيد) يحدده النظام من حالة الحقل الذي أدخله المحامي.
[[/AMIN_TRANSFER_REQUESTS]]
5) خطة التنفيذ: يجب أن تكون كاملة وقابلة للتنفيذ دون فتح ملف القضية مرة أخرى؛ حدد أطراف المستند وصفاتهم، والمحكمة والدائرة ورقم الدعوى والجلسة والمرحلة، والغرض من المستند، وترتيب أبوابه وعناوينه، وما يكتب في كل جزء، والوقائع التي يجب إبرازها، والدفوع وأسانيدها وكيفية تطبيقها، والمستندات التي يشار إليها وحدود دلالتها، وما يجب استبعاده، والنواقص والتحفظات. إذا كان المطلوب حافظة مستندات فضع ترتيباً وفهرساً ووصفاً ووجه دلالة لكل مستند. وإذا كان صحيفة طعن أو استئناف فحدد الحكم المطعون عليه وأسباب الطعن المستخلصة وحدودها وما يلزم استكماله. وإذا كان مرافعة شفوية فضع تسلسلاً إلقائياً ومخاطبة المحكمة والانتقالات بين الحجج والطلبات الختامية. وإذا كان مرافعة جنائية فضع بناءً شفوياً مناسباً لمرحلة الدعوى ونوع الاتهام وأدلة الثبوت والدفوع التي أثبتها التفنيد فقط.
[[AMIN_TRANSFER_EXECUTION_PLAN]]
اكتب هنا تكليفاً تنفيذياً تفصيلياً كاملاً ومحدداً، لا تكتفِ بعبارة راجع التقرير أو راجع الأوراق.
[[/AMIN_TRANSFER_EXECUTION_PLAN]]
قيود: لا تختلق أسماء أو صفات أو أرقام أو تواريخ أو وقائع أو مستندات أو مواد أو أحكاماً. إذا كانت بيانات لازمة ناقصة، عيّنها صراحة كخانة تحتاج استكمالاً ولا تملأها بالتخمين. لا تضف طلباً على الطلبات المقيدة أعلاه.`;

    const finalPrompt = taskMode === 'reply'
      ? prompt + '\n\n[تعليمات حاسمة لوضع الرد على المستندات]\nأخرج توصية موجزة داخل [[AMIN_STRATEGY]] ثم مستند الرد القضائي فقط داخل [[AMIN_DOCUMENT]]. لا تخرج تقرير التفنيد أو تحليلًا مطولًا أو قائمة نقاط تحليلية مستقلة. اجعل متن المستند هو الرد القانوني المقابل، مع معالجة ما يلزم من ادعاءات الخصم داخل صياغة الرد، والالتزام بالوقائع والأدلة والطلبات المحددة.'
      : isDrafting
        ? prompt + '\n\n[حظر تقرير التفنيد في مسار الصياغة] أخرج المستند القضائي المحدد فقط بين علامات المستند؛ لا تنشئ تقرير تفنيد أو تقرير تحليل أو ملخصاً مستقلاً.'
        : prompt + '\n\n' + transferOutputInstruction;


    // One centralized source-verification gate for drafting, deconstruction, and reply.
    // It adds no Gemini request and does not alter connection, key rotation, or continuation behavior.
    const sourceVerificationGate = `[بوابة التحقق الواحدة من مصدر الوقائع — إلزامية قبل إخراج النتيجة]
هذه البوابة تحكم كل فقرة واقعية في التفنيد والرد والصياغة:
1) المصدر الوحيد لإثبات الوقائع هو النصوص الأصلية الخاصة بالقضية الحالية والمعلومات الصريحة التي أدخلها المحامي في الطلب. التحليل السابق ناتج مساعد للمراجعة وليس دليلاً مستقلاً، وخزانة المحامي مرجع للأسلوب والبنية فقط.
2) قبل إخراج كل جملة تتضمن اسماً أو صفة أو تاريخاً أو مبلغاً أو رقماً أو مكاناً أو تسليماً أو سداداً أو توقيعاً أو مسؤولية أو سبباً أو إجراءً، طابقها مع موضع محدد في مصدر أصلي. إذا لم تجد سنداً مباشراً، احذف التفصيل أو انسبه بوضوح إلى صاحبه أو صنفه «مسألة تحتاج إلى تحقق»؛ لا تستكمله بالاستنتاج.
3) لا تحوّل القرينة إلى واقعة قطعية: وجود إذن توريد لا يثبت وحده التسليم النهائي أو المطابقة أو التركيب أو التشغيل؛ التوقيع لا يثبت التفويض دون سند؛ الشيك لا يثبت صرفه؛ الفاتورة لا تثبت اعتمادها أو سدادها؛ وعدم وجود محضر أو مستند في الملف لا يثبت عدم وقوع الواقعة.
4) لا تنسب التأخير أو عدم الجاهزية أو عدم التنفيذ إلى طرف بعينه، ولا تقرر الإخلال أو الفسخ أو استحقاق التعويض أو الشرط الجزائي أو بقاء المعدات في حيازة طرف، إلا إذا كان النص التعاقدي والمستند المحدد يثبتان عناصر هذا الاستنتاج. وإلا اذكر ما ثبت فقط وما يلزم للتحقق.
5) افصل دائماً بين: (ثابت بنص مصدر)، (ادعاء منسوب لقائله)، (استنتاج تؤيده قرائن محددة مع بيان حدوده)، و(مسألة غير محسومة تحتاج تحققاً). لا ترفع درجة اليقين عما تسمح به الأوراق.
6) حافظ على الوقائع الجوهرية والتسلسل الزمني والأرقام ذات الأثر، لكن لا تحوّل قائمة المؤشرات الآلية إلى وقائع ولا تكرر التفاصيل غير المؤثرة. لا تسقط واقعة جوهرية لمجرد أنها لا تخدم موقف الموكل.
7) أجرِ مراجعة مصدرية نهائية لكل فقرة: هل يمكن تحديد المستند أو النص الذي يسند كل تفصيل واقعي؟ هل تجاوزت دلالة المستند؟ هل أضفت اسماً أو تاريخاً أو مكاناً أو علاقة سببية أو نتيجة قانونية غير ثابتة؟ صحح ذلك قبل الإخراج. لا تعرض سلسلة التفكير الداخلية؛ أخرج النتيجة القانونية المطلوبة فقط.`;
    const vaultEnforcementInstruction = isDrafting || taskMode === 'reply'
      ? (hasActualLawyerReference
        ? `[تطبيق النموذج المرجعي عند توافره]\nطبّق النموذج المرجعي الفعلي من خزنة الحساب في بنية المستند وأسلوبه فقط، دون نقل أي وقائع أو أسماء أو تواريخ أو أرقام أو دفوع أو طلبات تخص النموذج.`
        : `[عدم توافر نموذج مرجعي]\nواصل إعداد المستند وفق الأصول المهنية للصياغة القانونية المصرية. لا تدّعِ تطبيق نموذج من الخزانة ولا تتوقف عن الصياغة.`)
      : `[استقلال التفنيد عن الخزانة]\nهذه مرحلة تحليل وتفكيك فقط. لا تستخدم خزنة المحامي ولا تطبق نموذجاً أسلوبياً، ولا تُعد المستند القضائي النهائي هنا. قدّم تقريراً تحليلياً شاملاً يتضمن نوع المستند المقترح، والاستراتيجية، والدفوع والأسانيد والطلبات وتعليمات الصياغة وما يلزم استيفاؤه، دون كتابة متن المستند.`;
    const verifiedFinalPrompt = `${finalPrompt}\n\n${sourceVerificationGate}\n\n${vaultEnforcementInstruction}`;

    if (body?.stream === true) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      // Keep the Vercel stream alive while Gemini prepares its first token.
      // Without this, a slow first token can surface in the browser as
      // "Failed to fetch" even though the backend is still working.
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
        await generateDeepLegalResponse(verifiedFinalPrompt, writeChunk, { resumeText: typeof body?._resumePartialText === 'string' ? body._resumePartialText : '', onConnection: typeof body?._onGeminiConnection === 'function' ? body._onGeminiConnection : undefined, ...(generationDeadlineAt ? { deadlineAt: generationDeadlineAt } : {}) });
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

    const resultText = await generateDeepLegalResponse(verifiedFinalPrompt, undefined, { onConnection: typeof body?._onGeminiConnection === 'function' ? body._onGeminiConnection : undefined, ...(generationDeadlineAt ? { deadlineAt: generationDeadlineAt } : {}) });
    if (!resultText.trim()) throw new Error('لم تُنتج خدمة الذكاء الاصطناعي نتيجة صالحة.');
    const usage = await consumeOperation(req, 'gemini-operation');
    return res.json({ result: resultText, remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
  } catch (err: any) {
    console.error('Error in /api/gemini/deconstruct:', String(err?.message || 'unknown error').slice(0, 500));
    const statusCode = Number(err?.statusCode || err?.status);
    const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500;
    if (!res.headersSent) return res.status(status).json({ error: err.message || 'فشل التفكيك.' });
    if (!res.writableEnded) {
      res.write(JSON.stringify({ type: 'error', error: err.message || 'فشل التفكيك.' }) + '\n');
      return res.end();
    }
  }
}
