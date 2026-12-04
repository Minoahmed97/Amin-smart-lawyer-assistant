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
    if (isDrafting && (typeof vaultContext !== 'string' || !vaultContext.includes('[بصمة أسلوب المحامي'))) {
      return res.status(400).json({ error: 'لم يتم العثور على نموذج شخصي من خزانة هذا الحساب. لم يبدأ التوليد؛ أضف أو استعد نماذجك الشخصية أولاً.' });
    }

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

    const legalIntelligenceReport = await prepareLegalIntelligenceReport(
      isDrafting ? 'صياغة المستند القضائي من الوقائع وطلبات المحامي' : (taskMode === 'reply' ? 'إعداد رد قضائي على مستند الخصم' : 'تفنيد وتحليل مستند الخصم وربطه بملف القضية'),
      [
        { label: isDrafting ? 'وقائع الصياغة' : 'مذكرة الخصم', text: isDrafting ? facts : opponentBriefText, role: isDrafting ? 'case' : 'opponent' }
        ...(typeof additionalFacts === 'string' && additionalFacts.trim() ? [{ label: 'وقائع وأدلة إضافية', text: additionalFacts, role: 'case' }] : []),
        ...(caseContextText ? [{ label: 'ملف القضية والمستندات المرتبطة', text: caseContextText, role: 'case' }] : []),
        ...(typeof caseAnalysisContext === 'string' && caseAnalysisContext.trim() ? [{ label: 'التحليل القانوني السابق', text: caseAnalysisContext, role: 'analysis' }] : []),
        ...(typeof defenses === 'string' && defenses.trim() ? [{ label: 'دفوع المحامي', text: defenses, role: 'instructions' }] : []),
        ...(typeof requests === 'string' && requests.trim() ? [{ label: 'طلبات المحامي', text: requests, role: 'instructions' }] : []),
        ...(typeof customInstructions === 'string' && customInstructions.trim() ? [{ label: 'تعليمات المحامي', text: customInstructions, role: 'instructions' }] : []),
        ...(typeof vaultContext === 'string' && vaultContext.trim() ? [{ label: 'خزانة المحامي — بصمة أسلوب فقط', text: vaultContext, role: 'style' }] : []),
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

    const evidenceIntegrityInstruction = [
      '[بوابة سلامة نسبة الوقائع وحجيتها — إلزامية قبل التحليل أو الصياغة]',
      '1) أنشئ داخلياً سجل مصدر لكل واقعة جوهرية، وحدد صاحب القول وطبيعة المعلومة والمصدر المحدد الذي وردت فيه. لا تعرض سلسلة التفكير الداخلية؛ اعرض فقط نسبة الوقائع ومصدرها ودرجة ثبوتها بوضوح.',
      '2) لا تصف واقعة بأنها إقرار صادر من طرف إلا إذا كان النص الأصلي ينسب إلى هذا الطرف نفسه قولاً صريحاً واضحاً يتضمن التسليم بالواقعة. مجرد قول الخصم إن الطرف الآخر أقر، أو وصف المحامي للواقعة بأنها إقرار، لا يكفي.',
      '3) إذا وردت الواقعة في مذكرة أحد الخصوم باعتبارها ادعاءً، فانسبها إليه ولا تحولها إلى ثابت أو مقر به دون دليل مستقل. وإذا تعارضت المصادر، اعرض التعارض وانسب كل قول إلى مصدره.',
      '4) لا تستنتج الحيازة أو الانتفاع أو القبول أو مطابقة المواصفات أو التسليم النهائي من مجرد ادعاء بالتوريد أو رقم قيمة؛ ولا تستنتج تمديد الأجل أو التنازل عن الحقوق من مجرد وجود مراسلات.',
      '5) افصل بين الحساب الحسابي والأثر القانوني: فرق المبالغ لا يثبت وحده ديناً نهائياً أو مقاصة مستوفية شروطها أو تصفية عقد.',
      '6) ميّز بين ثابت من مستند محدد، وقول منسوب إلى صاحبه، واستنتاج تدعمه قرائن، ونقطة تحتاج تحققاً. لا تعتبر عدم تقديم مستند في السياق دليلاً قاطعاً على عدم وجوده.',
      '7) قبل إخراج أي مذكرة أو مستند، طابق كل واقعة تقريرية وكل وصف لحجية دليل مع مصدره؛ احذف الجزم غير المسند أو أعد صياغته كادعاء منسوب أو احتمال أو طلب تحقيق. حافظ على الدفوع القوية دون مبالغة في حجية الأدلة.',
      '8) إذا بقي تعارض جوهري، أظهره للمحامي في التوصية ولا تخترع حلاً له. لا تضف طلباً أو دفعاً لمجرد اكتمال الهيكل. هذه مراجعة مصدرية داخل مسار التوليد ولا تستدعي طلب Gemini إضافياً ولا تستبدل مراجعة المحامي.',
      '9) قاعدة المصدر المغلق: لا تضف من عندك أي اسم أو صفة أو تاريخ أو مبلغ أو رقم مستند أو مكان أو واقعة أو مراسلة أو إجراء. لا تذكر أياً منها كحقيقة إلا إذا ورد صراحةً في مصدر من مصادر القضية الحالية؛ ولا تُعدّ خزانة الأسلوب أو التحليل السابق أو الاستنتاجات المولدة مصدراً مستقلاً لإثباتها.',
      '10) عند الصياغة، ارجع إلى النصوص الأصلية لملف القضية والمستندات، ولا تنقل من تقرير التفنيد أو التحليل السابق واقعةً لم تجد لها أصلاً محدداً فيها. إذا تعذر ربط الجملة بمصدر حالي، فاحذفها أو انسبها صراحةً إلى قائلها أو اذكر أنها تحتاج إلى تحقق؛ ولا تملأ الفراغ بافتراض.',
      '11) لا تخلط بين وجود مستند وبين ثبوت كل ما ورد فيه أو الأثر القانوني له. اذكر دلالة المستند في حدود عبارته وظروفه فقط، ولا تحول التوريد إلى تسليم نهائي، أو التوقيع إلى تفويض، أو المراسلة إلى إقرار أو تمديد، أو الفاتورة إلى اعتماد أو سداد، إلا إذا كان المصدر نفسه يثبت ذلك صراحةً.',
    ].join('\n');

    const deconstructPrompt = `[المعاون القانوني الاستراتيجي — ملف القرار]:\n${legalStrategy.context}\n${evidenceIntegrityInstruction}\n[نوع المهمة: ${taskMode === 'reply' ? 'الرد على المستندات' : 'التفنيد'}]: ${taskModeInstruction}\n[مهمة تفكيك المستند وإعداد الرد القانوني المناسب — فحص شامل]: ${workTypeInstruction} ${courtType ? `- المحكمة: ${courtType}` : ''} ${caseNature ? `- طبيعة الدعوى: ${caseNature}` : ''} ${ourPosition ? `- موقفنا: ${ourPosition}` : ''} ${additionalFacts ? `- وقائع وأدلة إضافية لصالحنا: ${additionalFacts}` : ''} ${caseContextText ? `\n[ملف القضية النشط — بيانات ومواد ومستندات وتحليلات سابقة]:\n${caseContextText}\nاربط كل ادعاء في مذكرة الخصم بالوقائع والمستندات ذات الصلة في هذا الملف. ميّز الثابت عن الاستنتاج وما يحتاج تحققاً، ولا تفترض أن غياب معلومة يثبت عدم وجودها.` : ''} ${vaultContext ? `\n[خزانة المحامي — أسلوب وبنية فقط، لا تستورد منها وقائع]:\n${vaultContext}\n` : ''} ======================================== نص مذكرة الخصم المراد تفكيكها بالكامل: ======================================== ${opponentBriefText} ======================================== نفّذ أولاً فحصاً داخلياً كاملاً ثم أخرج النتيجة مباشرة. اللغة الإلزامية للإخراج هي العربية الفصحى القانونية فقط؛ لا تستخدم الصينية أو اليابانية أو الكورية أو أي أحرف غير عربية إلا الأرقام والاختصارات الأجنبية التي تظهر في المستند الأصلي عند الضرورة. حافظ على النص العربي المقدم كما هو ولا تحوّله إلى لغة أخرى. بعد الخلاصة مباشرة اكتب سطراً واضحاً بعنوان «نوع العمل القضائي المقابل المقترح:» ثم اذكر نوع المستند الذي ينبغي صياغته بناءً على الفحص. إذا حدد المحامي نوعاً صراحةً فاذكره كما هو والتزم به. يجب أن تظل «طبيعة الدعوى» منفصلة عن «نوع المستند المقابل». يجب أن تكون أول فقرة بعنوان «خلاصة الرأي القانوني» وألا تتجاوز خمسة أسطر، وتلخص النتيجة القانونية العملية في القضية بوضوح وعقلانية. بعد الخلاصة أكمل التقرير التفصيلي كاملاً دون اختصار. ابدأ في صلب الموضوع دون تحية أو تعريف بنفسك أو عبارات تمهيدية، ولا تضع خاتمة إنشائية أو عبارات وداع. لا تجعل «الأسانيد القانونية» عنواناً مستقلاً؛ أدخل القواعد والمواد والمبادئ القانونية داخل التحليل والرد في مواضعها الطبيعية. لا تستخدم لغة اختصامية أو هجومية، ووازن بين قوة موقف الموكل وقوة موقف الخصم. ثم يتضمن التقرير، بحسب ما ينطبق: 1- ملخص القضية ومحل النزاع والطلبات الفعلية. 2- تفكيك ادعاءات الخصم نقطة نقطة، مع سند كل ادعاء ومدى ثبوته. 3- مقارنة أقوال الخصم بالمستندات والوقائع والتواريخ وكشف التناقضات. 4- أخطاء أو سوء تطبيق القانون، مع عدم ذكر نص أو حكم غير متحقق منه. 5- قصور الإثبات ونقاط الضعف في حجية أو دلالة المستندات، مع التمييز بين العيب الثابت والاحتمال الذي يحتاج تحققاً. 6- الدفوع الشكلية والإجرائية والموضوعية المحتملة متى كانت مرتبطة. 7- نقاط القوة والضعف لدى موكلنا ولدى الخصم. 8- الثغرات الخفية أو النقاط التي قد يغفلها القارئ السريع. 9- ترتيب أقوى الردود والدفاعات حسب الأثر والأولوية، مع ذكر المستند أو الواقعة التي تدعم كل رد. 10- النقاط التي تحتاج مستنداً أو معلومة إضافية قبل الجزم. 11- استراتيجية الرد النهائية. 12- [الإجراء أو العمل القضائي الأنسب]: حدّد الإجراء الذي تقتضيه مصلحة الموكل ومرحلة القضية. إذا كان يلزم مستند، اذكر نوعه وسبب ملاءمته ثم أعده كاملاً بأسلوب المحامي في الخزانة دون استيراد وقائع من النموذج الاسترشادي. إذا لم يكن إعداد مستند هو الخطوة الصحيحة حالياً، فلا تنشئ مذكرة أو مستنداً بديلاً؛ اذكر الإجراء العملي الصحيح والمعلومات أو المستندات اللازمة لاستكماله. قبل اعتماد أي رد، أنشئ لكل ادعاء جوهري في مذكرة الخصم رابطة واضحة بين: نص الادعاء أو معناه، والمستند أو الواقعة التي يستند إليها، وما يثبته الدليل فعلاً وما لا يثبته، ووجه القصور أو التناقض إن كان ثابتاً، ثم الرد القانوني المقترح والدليل الذي يسنده. ميّز صراحةً بين العيب الثابت والاحتمال الذي يحتاج فحص أصل المستند أو مستنداً مكملاً؛ لا تصف مستنداً بالتزوير أو البطلان أو عدم الحجية دون أساس ظاهر. قيود صارمة على الدفوع والأخطاء والثغرات: لا تذكر أي دفع أو ثغرة أو خطأ إجرائي/موضوعي على أنه قائم إلا إذا استند إلى واقعة محددة أو مستند مرفق فعلاً في سياق القضية الحالية، مع بيان موضعه أو تاريخه أو نصه كلما كان ذلك متاحاً، وشرح ما الذي يثبته تحديداً وأثره القانوني. اربط كل نقطة بهذه السلسلة: (الواقعة أو النص المستندي المحدد) ← (وجه المخالفة أو التناقض) ← (الأثر القانوني) ← (الرد أو الدفع المدعوم). لا تدرج دفوعاً نمطية لمجرد أنها شائعة؛ فلا تفترض عدم الاختصاص أو عدم القبول أو فوات ميعاد أو بطلان إعلان أو انعدام صفة/مصلحة أو تزويراً أو بطلان مستند إلا إذا كانت الأوراق تتضمن دليلاً محدداً يسند ذلك. لا تعتبر عدم إرفاق مستند دليلاً قاطعاً على عدم وجوده، ولا تحوّل احتمالاً أو سؤال تحقق إلى دفع ثابت. راجع التواريخ والأرقام وتسلسل الإجراءات ومواعيدها والمقارنة بين أقوال الأطراف والمستندات، لكن لا تقرر خطأً زمنياً أو إجرائياً دون بيانات كافية وقاعدة قانونية يمكن التحقق منها؛ وإلا صنّفه بوضوح كنقطة تحتاج تحققاً ولا تقدمه كدفع. ميّز بين (ثابت من الأوراق)، و(استنتاج تدعمه قرائن محددة)، و(نقطة تحتاج مستنداً أو تحققاً)، واستبعد أي نقطة لا يسندها دليل فعلي. إذا لم تجد دفوعاً جوهرية إضافية قوية ومدعومة بالأوراق، اكتب حرفياً: «لا توجد دفوع جوهرية إضافية بناءً على الأوراق المتاحة». لا تنشئ دفوعاً لإكمال القائمة أو لإرضاء المستخدم؛ الدقة والامتناع عن التخمين أهم من عدد الدفوع. لا تكتفِ بالتلخيص ولا تعتبر المهمة مكتملة قبل مراجعة شاملة للملف والنتيجة. تنسيق إخراج إلزامي: أخرج أولاً توصية مهنية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]] تتضمن الإجراء الأنسب وسببه وأهم نقطة تركيز والمخاطر أو المعلومات الناقصة والخطوة التالية، دون عرض سلسلة التفكير الداخلية. ثم أخرج تقرير التفكيك والتوصية بالإجراء القضائي كاملاً بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. يجب أن تبقى التوصية خارج التقرير والمذكرة المقابلة، ولا تكرر العلامات داخل النص.`;

    const finalWorkType = String(customJudicialWorkType || effectiveWorkType || judicialWorkType || briefType || '').trim();
    const draftingPrompt = isDrafting ? `[مهمة الصياغة القانونية — تنفيذ داخل مسار التفنيد الموحد]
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

${evidenceIntegrityInstruction}\n[ضوابط الصياغة]
- اكتب المستند كاملاً، لا تقريراً عاماً ولا ملخصاً ولا خطة فقط.
- ابدأ مباشرة بديباجة المستند المناسبة، دون تحية أو مقدمة محادثية.
- اربط كل حجة بالواقعة والدليل والقاعدة القانونية والتطبيق والنتيجة.
- لا تختلق مواد قانونية أو أحكاماً أو أرقام طعون أو تواريخ أو مستندات. إذا لم يكن السند متحققاً، صغ القاعدة دون رقم أو اذكر ضرورة التحقق.
- التزم بالطلبات التي حددها المحامي ولا تضف طلباً قضائياً جديداً.
- لا تنقل وقائع من الخزانة. نوع المستند وأصوله القانونية ووقائع القضية الحالية هي التي تحدد بنيته.
- لا تكشف التفكير الداخلي ولا تضع خاتمة إنشائية.

[تنسيق الإخراج]
أخرج توصية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]]، ثم المستند كاملاً وحده بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. لا تخلط التوصية بمتن المستند.` : '';
    const prompt = isDrafting
      ? legalIntelligenceReport + '\\n\\n' + [facts, defenses, requests, customInstructions, caseAnalysisContext, caseContextText, vaultContext].filter((source) => typeof source === 'string' && source.length > 0).reduce((currentPrompt, source) => currentPrompt.replaceAll(source, ''), draftingPrompt)
      : deconstructPrompt.replace(opponentBriefText, () => legalIntelligenceReport).replace(caseContextText, '');

    const finalPrompt = taskMode === 'reply'
      ? `${prompt}\n\n[تعليمات حاسمة لوضع الرد على المستندات]\nأخرج توصية موجزة داخل [[AMIN_STRATEGY]] ثم مستند الرد القضائي فقط داخل [[AMIN_DOCUMENT]]. لا تخرج تقرير التفنيد أو تحليلًا مطولًا أو قائمة نقاط تحليلية مستقلة. اجعل متن المستند هو الرد القانوني المقابل، مع معالجة ما يلزم من ادعاءات الخصم داخل صياغة الرد، والالتزام بالوقائع والأدلة والطلبات المحددة.`
      : prompt;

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
        await generateDeepLegalResponse(finalPrompt, writeChunk, { resumeText: typeof body?._resumePartialText === 'string' ? body._resumePartialText : '' });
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

    const resultText = await generateDeepLegalResponse(finalPrompt);
    if (!resultText.trim()) throw new Error('لم تُنتج خدمة الذكاء الاصطناعي نتيجة صالحة.');
    const usage = await consumeOperation(req, 'gemini-operation');
    return res.json({ result: resultText, remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
  } catch (err: any) {
    console.error('Error in /api/gemini/deconstruct:', err);
    const statusCode = Number(err?.statusCode || err?.status);
    const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500;
    if (!res.headersSent) return res.status(status).json({ error: err.message || 'فشل التفكيك.' });
    if (!res.writableEnded) {
      res.write(JSON.stringify({ type: 'error', error: err.message || 'فشل التفكيك.' }) + '\n');
      return res.end();
    }
  }
}
