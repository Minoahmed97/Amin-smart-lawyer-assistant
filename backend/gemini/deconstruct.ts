import { generateDeepLegalResponse } from './counter-brief.ts';

import { enforceAiCooldown, consumeOperation } from '../auth.ts';
import { rateLimit, limitBodyString } from '../security.ts';
import { prepareLegalStrategy } from './legal-strategy.ts';
import { prepareLegalIntelligenceReport } from './legal-intelligence.ts';
export default async function handler(req: any, res: any) {
  const deadlineAt = Date.now() + 270_000;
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
    const excludedModels = (() => {
      let raw = body?._deconstructExcludedModels;
      if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = []; } }
      const excluded = Array.isArray(raw) ? raw.filter((value: unknown) => typeof value === 'string') : [];
      let deadlines: Record<string, number> = {};
      try { const parsed = typeof body?._deconstructModelQuotaUntil === 'string' ? JSON.parse(body._deconstructModelQuotaUntil) : body?._deconstructModelQuotaUntil; if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) deadlines = parsed; } catch {}
      const now = Date.now();
      return excluded.filter((model: string) => Number.isFinite(Number(deadlines[model])) && Number(deadlines[model]) > now);
    })();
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
      sourceDocumentType,
      mandatoryRequests,
      ourPosition,
      additionalFacts,
      vaultContext,
      jurisdictionContext,
      caseContext,
    } = body || {};

    const taskInputText = isDrafting ? facts : opponentBriefText;
    if (typeof taskInputText !== 'string' || !taskInputText.trim()) {
      return res.status(400).json({ error: isDrafting ? 'يرجى كتابة وقائع العمل القانوني المطلوب صياغته.' : 'يرجى تقديم المستند أو النص المراد فحصه.' });
    }
    const hasActualLawyerReference = typeof vaultContext === 'string'
      && vaultContext.includes('[النموذج المرجعي المختار')
      && vaultContext.includes('[بصمة أسلوب المحامي — مرجع فعلي');
    const hasLawyerStyleProfile = typeof vaultContext === 'string'
      && (vaultContext.includes('[بصمة أسلوب المحامي — استخدام أسلوبي فقط]') || vaultContext.includes('[مرجع أسلوبي فقط'));
    // Deconstruction and drafting use the selected real vault reference when available; source-verification remains authoritative.

    const isDurableWorkerContinuation = String(req?.headers?.['x-amin-internal-job-stage'] || '') === '1'
      && Boolean(String(body?._jobId || '').trim())
      && (typeof body?._deconstructPipelineState === 'string' || Number(body?._deconstructRetryCount || 0) > 0);
    if (!isDurableWorkerContinuation) {
      rateLimit(req, 'gemini-deconstruct', 8, 10 * 60 * 1000);
      await enforceAiCooldown(req);
    }

    limitBodyString(taskInputText, 900000, isDrafting ? 'وقائع الصياغة' : 'المستند المقدم');
    limitBodyString(vaultContext, 50000, 'سياق الخزانة');
    limitBodyString(jurisdictionContext, 12000, 'تصنيف جهة القضاء');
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
        { label: isDrafting ? 'وقائع الصياغة' : 'المستند المقدم للفحص', text: isDrafting ? facts : opponentBriefText },
        ...(!isDrafting && typeof sourceDocumentType === 'string' && sourceDocumentType.trim() ? [{ label: 'تسمية مبدئية لنوع المستند أدخلها المحامي — يجب التحقق منها من المصدر', text: sourceDocumentType }] : []),
        ...(!isDrafting && typeof mandatoryRequests === 'string' && mandatoryRequests.trim() ? [{ label: 'الطلبات الإلزامية التي حددها المحامي', text: mandatoryRequests }] : []),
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
        ? `- نوع المستند الذي اختاره المحامي للتنفيذ: "${requestedWorkType}". التزم بهذا النوع تحديداً ولا تستبدله. إذا ظهر تعارض قانوني أو إجرائي جوهري فاذكره في التقرير دون تغيير التكليف.`
        : '- لم يحدد المحامي نوع المستند المطلوب. شخّص الموضوع ونوع المستند المقدم والطلبات والمرحلة الإجرائية أولاً، ثم اختر بنفسك أدق نوع مستند مقابل يخدم الهدف وتسمح به الأوراق. لا تفترض أن المستند المقدم مذكرة، ولا أن الرد يجب أن يكون مذكرة. قد يكون المطلوب إنذاراً أو صحيفة أو حافظة أو مذكرة أو طلباً أو مرافعة شفوية أو إجراء آخر. لا تختَر نوعاً لا تسنده الأوراق؛ وإذا تعذر الحسم اذكر المعلومة الناقصة ولا تخترع.';

    const taskModeInstruction = taskMode === 'reply'
      ? 'مهمة الرد على المستندات فقط: افحص المستند والسياق بالقدر اللازم ثم اكتب الرد القضائي الكامل المناسب بصيغة مستند جاهز للمراجعة، دون إخراج تقرير تفنيد مطول أو أقسام تحليل منفصلة. اربط الرد بالوقائع والأدلة المتاحة ولا تضف طلبات أو دفوعاً غير مسندة.'
      : 'مهمة التفنيد: أخرج تقرير التفنيد والتحليل الشامل، ثم حدد الإجراء أو العمل القضائي الأنسب بناءً على التشخيص. أعد المستند المناسب فقط إذا كان التشخيص يقتضي إعداده، ولا تفترض أن المطلوب مذكرة أو أن وجود مستند ختامي أمر لازم.';

    const judicialSystemClassificationInstruction = `[تصنيف نوع الدعوى وجهة القضاء — إلزامي قبل بدء التفنيد]
ابدأ بتحديد الفرع القضائي الذي تنتمي إليه الدعوى الحالية، ولا تكتفِ بتسمية نوع المستند. اختر تصنيفاً واحداً فقط من: (1) مدني/القضاء العادي، (2) أسرة/أحوال شخصية، (3) مجلس الدولة/القضاء الإداري، (4) جنائي، أو (5) غير محسوم إذا لم تكفِ الأوراق.
استند في التصنيف إلى عنوان المحكمة إن وجد، وطبيعة الطلبات، وصفات الخصوم، وموضوع النزاع، والمرحلة الإجرائية والنصوص الواردة في المستند. اذكر الدليل المحدد الذي أدى إلى التصنيف ودرجة الثقة (مرتفعة/متوسطة/منخفضة). افصل بين نوع الدعوى ونوع المستند محل الفحص ونوع المستند الذي سيُنشأ.
لا تجعل مجرد وجود عقد سبباً لتصنيف النزاع إدارياً أو مدنياً دون فحص الطلبات والخصوم. لكن إذا كان التكليف أو المستند يثبت أنه دعوى صحة توقيع على عقد، فالتصنيف مدني أمام القضاء العادي، والمحكمة الجزئية المدنية المختصة بحسب الاختصاص المحلي والنوعي؛ والاستئناف المتعلق بها مدني. لا تدخل مجلس الدولة أو القضاء الإداري في هذه الحالة.
لا تصنف النزاع أسرياً إلا إذا كان موضوعه من مسائل الأحوال الشخصية، ولا جنائياً إلا إذا كان متعلقاً باتهام أو دعوى جنائية، ولا إدارياً إلا إذا كانت جهة الإدارة أو قرار إداري أو منازعة إدارية عنصراً حقيقياً في الطلبات والوقائع.
أخرج التصنيف في بداية التقرير، وأعد القيمة نفسها في حقل النقل المنظم [[AMIN_TRANSFER_JUDICIAL_SYSTEM]]، مع الدليل ودرجة الثقة. إذا تعذر الحسم، اكتب «غير محسوم» ولا تخترع.`;

    const statementOfClaimJurisdictionRule = /^(?:صحيفة|عريضة|دعوى)(?:\s|$)/.test(requestedWorkType)
      ? `[حظر إدراج دفوع الاختصاص في صحيفة الدعوى] نوع العمل المطلوب هو «${requestedWorkType}». لا تكتب داخل صحيفة الدعوى دفعاً بعدم اختصاص مجلس الدولة أو القضاء العادي، ولا طلب إحالة بين جهتي القضاء، ولا تشرح أن جهة قضائية أخرى غير مختصة. صحيفة الدعوى تُوجَّه إلى المحكمة التي حددها المحامي، ولا تحتاج إلى مناقشة اختصاص جهة قضائية أخرى لمجرد أن الدعوى مدنية أو أن المحكمة المختارة من القضاء العادي. لا تنشئ هذا الدفع في حقل [[AMIN_TRANSFER_DEFENSES]] ولا تنقله إلى الصياغة. إذا كشفت الأوراق عن تعارض حقيقي ومؤثر في جهة القضاء، اذكره كملاحظة مستقلة للمحامي خارج الدفوع المقترحة، واطلب اعتماده قبل أي تغيير؛ ولا تصغه كدفع داخل الصحيفة.`
      : `[ضبط دفوع الاختصاص] لا تنشئ دفعاً بعدم الاختصاص الولائي أو طلب إحالة بين القضاء العادي ومجلس الدولة لمجرد الاحتمال أو كدفع نمطي. لا يُدرج إلا إذا كانت هناك منازعة قائمة أمام جهة قضائية غير مختصة بالفعل، وتوجد في الملف وقائع محددة تسند الدفع، وكان نوع المستند والمرحلة يسمحان بإبدائه. إذا لم تتوافر هذه الشروط، استبعده تماماً من الدفوع وحقل النقل.`;

    const deconstructPrompt = `${String(jurisdictionContext || judicialSystemClassificationInstruction)}\\n\\n${judicialSystemClassificationInstruction}\\n\\n${statementOfClaimJurisdictionRule}\n\n[المعاون القانوني الاستراتيجي هو العقل الموجه] ابدأ بتحديد قراره العملي (الإجراء الأنسب وهدفه وخطة تنفيذه) ثم ابنِ التفنيد كله لخدمة هذا القرار.\n[قاعدة أولى] إذا طلب المحامي في تعليماته إعداد إجراء أو محرر بناءً على المستند (مثل دعوى صحة توقيع على عقد) فلا تكتفِ بفحص العيوب: ضع خطة تنفيذ كاملة لهذا الطلب توجَّه إلى الصياغة، ونبّه فقط إلى العيوب المؤثرة فيه.\n[المعاون القانوني الاستراتيجي — ملف القرار]:\n${legalStrategy.context}\n[تصنيف المستند الأصلي المقدم للفحص]: ${String(sourceDocumentType || '').trim() ? 'تسمية مبدئية أدخلها المحامي: "' + String(sourceDocumentType).trim() + '". اختبرها مقابل شكل المستند ومحتواه ونصه؛ صححها إذا خالفت المصدر، ولا تعتبرها حقيقة لمجرد إدخالها.' : 'لم يحدد المحامي نوعه؛ صنّفه من شكل المستند ومحتواه ولا تفترض أنه مذكرة.'}\n[الطلبات الإلزامية للمحامي]: ${String(mandatoryRequests || '').trim() || 'لم يحدد المحامي طلبات إلزامية؛ اقترح الطلبات التي تسندها الوقائع والمرحلة فقط، وميّز المقترح عن الطلب المعتمد.'}\n[نوع المهمة: ${taskMode === 'reply' ? 'الرد على المستندات' : 'التفنيد'}]: ${taskModeInstruction}\n[مهمة تفكيك المستند وإعداد الرد القانوني المناسب — فحص شامل]: ${workTypeInstruction} ${courtType ? `- المحكمة: ${courtType}` : ''} ${caseNature ? `- طبيعة الدعوى: ${caseNature}` : ''} ${ourPosition ? `- موقفنا: ${ourPosition}` : ''} ${additionalFacts ? `- وقائع وأدلة إضافية لصالحنا: ${additionalFacts}` : ''} ${caseContextText ? `\n[ملف القضية النشط — بيانات ومواد ومستندات وتحليلات سابقة]:\n${caseContextText}\nاربط كل ادعاء أو طلب وارد في المستند المقدم بالفحص بالوقائع والمستندات ذات الصلة في هذا الملف. ميّز الثابت عن الاستنتاج وما يحتاج تحققاً، ولا تفترض أن غياب معلومة يثبت عدم وجودها.` : ''} ======================================== نص المستند المقدم للفحص: ======================================== ${opponentBriefText} ======================================== نفّذ أولاً فحصاً داخلياً كاملاً ثم أخرج النتيجة مباشرة. اللغة الإلزامية للإخراج هي العربية الفصحى القانونية فقط؛ لا تستخدم الصينية أو اليابانية أو الكورية أو أي أحرف غير عربية إلا الأرقام والاختصارات الأجنبية التي تظهر في المستند الأصلي عند الضرورة. حافظ على النص العربي المقدم كما هو ولا تحوّله إلى لغة أخرى. بعد الخلاصة مباشرة اكتب سطراً واضحاً بعنوان «نوع العمل القضائي المقابل المقترح:» ثم اذكر نوع المستند الذي ينبغي صياغته بناءً على الفحص. إذا حدد المحامي نوعاً صراحةً فاذكره كما هو والتزم به. يجب أن تظل «طبيعة الدعوى» منفصلة عن «نوع المستند المقابل». يجب أن تكون أول فقرة بعنوان «خلاصة الرأي القانوني» وألا تتجاوز خمسة أسطر، وتلخص النتيجة القانونية العملية في القضية بوضوح وعقلانية. بعد الخلاصة أكمل التقرير التفصيلي كاملاً دون اختصار. ابدأ في صلب الموضوع دون تحية أو تعريف بنفسك أو عبارات تمهيدية، ولا تضع خاتمة إنشائية أو عبارات وداع. لا تجعل «الأسانيد القانونية» عنواناً مستقلاً؛ أدخل القواعد والمواد والمبادئ القانونية داخل التحليل والرد في مواضعها الطبيعية. لا تستخدم لغة اختصامية أو هجومية، ووازن بين قوة موقف الموكل وقوة موقف الخصم. ثم يتضمن التقرير، بحسب ما ينطبق: 1- ملخص القضية ومحل النزاع والطلبات الفعلية. 2- تفكيك ادعاءات الخصم نقطة نقطة، مع سند كل ادعاء ومدى ثبوته. 3- مقارنة أقوال الخصم بالمستندات والوقائع والتواريخ وكشف التناقضات. 4- أخطاء أو سوء تطبيق القانون، مع عدم ذكر نص أو حكم غير متحقق منه. 5- قصور الإثبات ونقاط الضعف في حجية أو دلالة المستندات، مع التمييز بين العيب الثابت والاحتمال الذي يحتاج تحققاً. 6- الدفوع الشكلية والإجرائية والموضوعية المحتملة متى كانت مرتبطة. 7- نقاط القوة والضعف لدى موكلنا ولدى الخصم. 8- الثغرات الخفية أو النقاط التي قد يغفلها القارئ السريع. 9- ترتيب أقوى الردود والدفاعات حسب الأثر والأولوية، مع ذكر المستند أو الواقعة التي تدعم كل رد. 10- النقاط التي تحتاج مستنداً أو معلومة إضافية قبل الجزم. 11- استراتيجية الرد النهائية. 12- [الإجراء أو العمل القضائي الأنسب]: حدّد الإجراء الذي تقتضيه مصلحة الموكل ومرحلة القضية. إذا كان يلزم مستند، اذكر نوعه وسبب ملاءمته ثم أعده كاملاً بأسلوب المحامي في الخزانة دون استيراد وقائع من النموذج الاسترشادي. إذا لم يكن إعداد مستند هو الخطوة الصحيحة حالياً، فلا تنشئ مذكرة أو مستنداً بديلاً؛ اذكر الإجراء العملي الصحيح والمعلومات أو المستندات اللازمة لاستكماله. لا تكتب متن المستند القضائي النهائي في مرحلة التفنيد؛ اكتفِ بتحديد نوع المستند المناسب وبيان الاستراتيجية والدفوع والأسانيد والطلبات وتعليمات الصياغة وما يجب إدراجه أو استبعاده، مع تحديد النواقص التي يلزم استيفاؤها. قبل اعتماد أي رد، أنشئ لكل ادعاء جوهري في المستند المقدم للفحص رابطة واضحة بين: نص الادعاء أو معناه، والمستند أو الواقعة التي يستند إليها، وما يثبته الدليل فعلاً وما لا يثبته، ووجه القصور أو التناقض إن كان ثابتاً، ثم الرد القانوني المقترح والدليل الذي يسنده. ميّز صراحةً بين العيب الثابت والاحتمال الذي يحتاج فحص أصل المستند أو مستنداً مكملاً؛ لا تصف مستنداً بالتزوير أو البطلان أو عدم الحجية دون أساس ظاهر. قيود صارمة على الدفوع والأخطاء والثغرات: لا تذكر أي دفع أو ثغرة أو خطأ إجرائي/موضوعي على أنه قائم إلا إذا استند إلى واقعة محددة أو مستند مرفق فعلاً في سياق القضية الحالية، مع بيان موضعه أو تاريخه أو نصه كلما كان ذلك متاحاً، وشرح ما الذي يثبته تحديداً وأثره القانوني. اربط كل نقطة بهذه السلسلة: (الواقعة أو النص المستندي المحدد) ← (وجه المخالفة أو التناقض) ← (الأثر القانوني) ← (الرد أو الدفع المدعوم). لا تدرج دفوعاً نمطية لمجرد أنها شائعة؛ فلا تفترض عدم الاختصاص أو عدم القبول أو فوات ميعاد أو بطلان إعلان أو انعدام صفة/مصلحة أو تزويراً أو بطلان مستند إلا إذا كانت الأوراق تتضمن دليلاً محدداً يسند ذلك. لا تعتبر عدم إرفاق مستند دليلاً قاطعاً على عدم وجوده، ولا تحوّل احتمالاً أو سؤال تحقق إلى دفع ثابت. راجع التواريخ والأرقام وتسلسل الإجراءات ومواعيدها والمقارنة بين أقوال الأطراف والمستندات، لكن لا تقرر خطأً زمنياً أو إجرائياً دون بيانات كافية وقاعدة قانونية يمكن التحقق منها؛ وإلا صنّفه بوضوح كنقطة تحتاج تحققاً ولا تقدمه كدفع. ميّز بين (ثابت من الأوراق)، و(استنتاج تدعمه قرائن محددة)، و(نقطة تحتاج مستنداً أو تحققاً)، واستبعد أي نقطة لا يسندها دليل فعلي. إذا لم تجد دفوعاً جوهرية إضافية قوية ومدعومة بالأوراق، اكتب حرفياً: «لا توجد دفوع جوهرية إضافية بناءً على الأوراق المتاحة». لا تنشئ دفوعاً لإكمال القائمة أو لإرضاء المستخدم؛ الدقة والامتناع عن التخمين أهم من عدد الدفوع. لا تكتفِ بالتلخيص ولا تعتبر المهمة مكتملة قبل مراجعة شاملة للملف والنتيجة. تنسيق إخراج إلزامي: أخرج أولاً توصية مهنية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]] تتضمن الإجراء الأنسب وسببه وأهم نقطة تركيز والمخاطر أو المعلومات الناقصة والخطوة التالية، دون عرض سلسلة التفكير الداخلية. ثم أخرج تقرير التفكيك والتوصية بالإجراء القضائي كاملاً بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. يجب أن تبقى التوصية خارج التقرير والمذكرة المقابلة، ولا تكرر العلامات داخل النص.`;

    const finalWorkType = String(customJudicialWorkType || effectiveWorkType || judicialWorkType || briefType || '').trim();
    const draftingPrompt = isDrafting ? `[مهمة الصياغة القانونية المستقلة] [ملف القرار الاستراتيجي] ${legalStrategy.context} اكتب المستند القضائي المطلوب كاملاً بالعربية القانونية المصرية، وفق نوع العمل المحدد ومرحلة الدعوى والوقائع والطلبات. لا تفترض تلقائياً أنه مذكرة دفاع. إذا حدد المحامي نوع المستند فالتزم به ولا تستبدله. [نوع المستند المطلوب] ${finalWorkType || 'لم يحدد نوعاً بعينه؛ استنتج النوع الأنسب من الوقائع والطلبات والمرحلة دون افتراض غير مسند.'} [بيانات القضية] المحكمة: ${courtType || ''} | الدائرة: ${circuit || ''} الموكل وصفته: ${clientName || ''} — ${clientRole || ''} الخصم: ${opponentName || ''} | رقم الدعوى: ${caseNumber || ''} | الجلسة: ${sessionDate || ''} [الوقائع والمستندات] ${facts || ''} [دفوع المحامي] ${defenses || 'لم يحدد المحامي دفوعاً مستقلة.'} [طلبات المحامي — التزم بها دون إضافة أو حذف أو توسيع] ${requests || 'لم يحدد المحامي طلبات صراحةً؛ لا تفترض تفويضاً مفتوحاً.'} [تعليمات المحامي] ${customInstructions || 'لا توجد تعليمات إضافية.'} [تحليل سابق مرتبط بالقضية] ${caseAnalysisContext || ''} طابق التحليل السابق مع الوقائع الحالية، ولا تنقل استنتاجاً أو دفعاً دون سند. [ملف القضية المنظم] ${caseContextText || ''} [خزانة المحامي — بصمة أسلوب وبنية فقط] ${vaultContext || ''} استخلص أسلوب المحامي وبنية المستند دون نقل أي وقائع أو أسماء أو تواريخ أو أرقام أو طلبات أو دفوع خاصة بالنموذج. [ضوابط الصياغة] - اكتب المستند كاملاً، لا تقريراً عاماً ولا ملخصاً ولا خطة فقط. - ابدأ مباشرة بديباجة المستند المناسبة، دون تحية أو مقدمة محادثية. لا تنشئ تقرير تفنيد أو تقرير تحليل أو ملخصاً تحليلياً مستقلاً؛ المطلوب هو المستند القضائي المحدد فقط. - اربط كل حجة بالواقعة والدليل والقاعدة القانونية والتطبيق والنتيجة. - لا تختلق مواد قانونية أو أحكاماً أو أرقام طعون أو تواريخ أو مستندات. إذا لم يكن السند متحققاً، صغ القاعدة دون رقم أو اذكر ضرورة التحقق. - التزم بالطلبات التي حددها المحامي ولا تضف طلباً قضائياً جديداً. - لا تنقل وقائع من الخزانة. نوع المستند وأصوله القانونية ووقائع القضية الحالية هي التي تحدد بنيته. - لا تكشف التفكير الداخلي ولا تضع خاتمة إنشائية. [تنسيق الإخراج] أخرج توصية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]]، ثم المستند كاملاً وحده بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. لا تخلط التوصية بمتن المستند.` : '';
    const prompt = isDrafting
      ? draftingPrompt
      : deconstructPrompt.replace(opponentBriefText, () => legalIntelligenceReport).replace(caseContextText, '');

    const transferOutputInstruction = `[حقول النقل المنظمة من التفنيد إلى الصياغة — أخرجها بعد اكتمال التقرير داخل متن تقرير التفنيد، ولا تكتب المستند القضائي النهائي هنا] 0) أعد جهة القضاء التي سبق تحديدها، واختر قيمة واحدة: مدني/القضاء العادي أو أسرة أو مجلس الدولة/القضاء الإداري أو جنائي أو غير محسوم. أرفق الدليل النصي ودرجة الثقة، ولا تغيّر التصنيف بين التقرير وحقل النقل. [[AMIN_TRANSFER_JUDICIAL_SYSTEM]] اكتب التصنيف القضائي والدليل ودرجة الثقة. [[/AMIN_TRANSFER_JUDICIAL_SYSTEM]] 1) استخرج الوقائع والتسلسل الزمني والأطراف والطلبات والبيانات الرقمية ذات الصلة من المصادر الحالية. ميّز بوضوح بين الواقعة الثابتة وادعاء الخصم وما يحتاج إلى تحقق، ولا تضف استنتاجاً قانونياً إلى حقل الوقائع. [[AMIN_TRANSFER_FACTS]] اكتب هنا الوقائع المستخلصة كاملة وبترتيب مفهوم، مع نسبة الادعاءات إلى أصحابها والتنبيه إلى ما لم يثبت. [[/AMIN_TRANSFER_FACTS]] 2) اكتب شرحاً وافياً لموضوع النزاع ونتيجة الفحص وأوجه القوة والضعف والدفوع المقترحة وأسانيدها الواقعية والقانونية. لا تدرج دفع عدم اختصاص أو إحالة بين مجلس الدولة والقضاء العادي في حقل النقل إذا كان نوع العمل صحيفة دعوى؛ لا تذكره إلا كملاحظة مستقلة خارج الدفوع إذا ظهر تعارض حقيقي يستلزم مراجعة المحامي. ، مع بيان المستند المؤيد لكل دفع وحدود دلالته والمعلومات الناقصة والمخاطر. اجعل هذا الحقل تعليمات عمل للصائغ، لا مسودة مستند قضائي ولا تقريراً مطلوباً إعادة طباعته. [[AMIN_TRANSFER_DEFENSES]] اكتب هنا شرح الموضوع كاملاً والدفوع المقترحة وتعليمات بناء المستند. [[/AMIN_TRANSFER_DEFENSES]] 3) حدّد نوع المستند القضائي الواجب إعداده بذاته، لا طبيعة الدعوى ولا الإجراء المجرد. استخدم اسماً محدداً ومفهوماً. قد يكون مذكرة بدفاع أو تعقيب أو صحيفة دعوى أو استئناف أو طعن أو حافظة مستندات أو إنذاراً رسمياً أو تظلماً أو طلباً أو مرافعة شفوية جنائية أو غير ذلك مما تسنده الأوراق. يجب ألا يكون النوع الافتراضي مذكرة. [[AMIN_TRANSFER_DOCUMENT_TYPE]] اكتب هنا نوع المستند المحدد فقط. [[/AMIN_TRANSFER_DOCUMENT_TYPE]] 4) اذكر نوع المستند الأصلي المقدم للفحص كما يثبته شكله ومحتواه، مستقلاً تماماً عن نوع المستند الذي سيُنشأ رداً عليه. إذا أدخل المحامي تسمية مبدئية فاختبرها ولا تنسخها تلقائياً؛ صححها عند التعارض، وإذا لم يمكن الجزم فاذكر أنه غير محسوم. [[AMIN_TRANSFER_SOURCE_DOCUMENT_TYPE]] اكتب نوع المستند المقدم للفحص كما فهمته من محتواه وشكله، مع التحفظ عند عدم اليقين. [[/AMIN_TRANSFER_SOURCE_DOCUMENT_TYPE]] 5) انقل الطلبات إلى الصائغ. إذا قدّم المحامي طلبات إلزامية، انقلها حرفياً دون حذف أو تعديل، وافصلها عن أي طلبات أخرى تقترحها أنت. وإذا لم يحدد طلبات إلزامية، اقترح فقط الطلبات التي تسندها الوقائع والأدلة والمرحلة، وسمّها بوضوح «طلبات مقترحة تحتاج اعتماد المحامي». [[AMIN_TRANSFER_REQUESTS]] الطلبات الإلزامية التي قدمها المحامي — إن وجدت — ثم الطلبات المقترحة التي تسندها الأوراق، مع فصل واضح بين القسمين. [[/AMIN_TRANSFER_REQUESTS]] إذا لم تسمح الأوراق بتحديد النوع أو الطلبات، اذكر ذلك صراحة ولا تخترع؛ ولا تخلط بين طبيعة الدعوى ونوع المستند أو بين الطلب المقترح والطلب الإلزامي.`;

    const decisionBindingInstruction = `[قرار العقل الموجه — ملزم لكل أجزاء النتيجة، ويتقدم على أي تعليمات سابقة تفترض أن المستند صادر من خصم] أولاً صنّف المدخل، ثم قرر: (أ) مستند عادي (عقد أو إيصال أو محرر) دون نزاع أو مشكلة مذكورة: هو مستند للفحص وليس ادعاء خصم. حدّد الإجراء الذي يقتضيه المستند نفسه (مثال: عقد عرفي موقّع قد يقتضي صحيفة دعوى صحة توقيع)، ونبّه إلى العيوب المؤثرة فيه، واذكر ما افترضته عن هدف الموكل. (ب) مشكلة أو نزاع يعرضه المحامي بشأن المستند: قدّم تقريراً عن المشكلة والإجراء الذي يعالجها. (ج) مذكرة أو صحيفة من خصم: فنّدها ورد عليها. لا تختر مجلس الدولة أو القضاء الإداري إلا إذا دلّت الأوراق على جهة إدارية ومنازعة إدارية. الإجراء الذي تقرره في [[AMIN_STRATEGY]] هو نفسه حرفياً في «نوع العمل القضائي المقابل المقترح» وفي بند الإجراء الأنسب وفي [[AMIN_TRANSFER_DOCUMENT_TYPE]]، وتُبنى الدفوع والطلبات وتعليمات الصياغة لخدمته. ${requestedWorkType && requestedWorkType !== '__smart__' ? `المحامي اختار «${requestedWorkType}» فالتزم به في كل المواضع السابقة؛ وإذا كان لا يناسب المستند فصرّح بذلك في أول سطر من التوصية واذكر البديل.` : ''}`;

    const finalPrompt = taskMode === 'reply'
      ? prompt + '\n\n[تعليمات حاسمة لوضع الرد على المستندات]\nأخرج توصية موجزة داخل [[AMIN_STRATEGY]] ثم مستند الرد القضائي فقط داخل [[AMIN_DOCUMENT]]. لا تخرج تقرير التفنيد أو تحليلًا مطولًا أو قائمة نقاط تحليلية مستقلة. اجعل متن المستند هو الرد القانوني المقابل، مع معالجة ما يلزم من ادعاءات الخصم داخل صياغة الرد، والالتزام بالوقائع والأدلة والطلبات المحددة.'
      : isDrafting
        ? prompt + '\n\n[حظر تقرير التفنيد في مسار الصياغة] أخرج المستند القضائي المحدد فقط بين علامات المستند؛ لا تنشئ تقرير تفنيد أو تقرير تحليل أو ملخصاً مستقلاً.'
        : prompt + '\n\n' + transferOutputInstruction + '\n\n' + decisionBindingInstruction;


    // One centralized source-verification gate for drafting, deconstruction, and reply.
    // It adds no Gemini request and does not alter connection, key rotation, or continuation behavior.
    const sourceVerificationGate = `[بوابة التحقق الواحدة من مصدر الوقائع — إلزامية قبل إخراج النتيجة] هذه البوابة تحكم كل فقرة واقعية في التفنيد والرد والصياغة: 1) المصدر الوحيد لإثبات الوقائع هو النصوص الأصلية الخاصة بالقضية الحالية والمعلومات الصريحة التي أدخلها المحامي في الطلب. التحليل السابق ناتج مساعد للمراجعة وليس دليلاً مستقلاً، وخزانة المحامي مرجع للأسلوب والبنية فقط. 2) قبل إخراج كل جملة تتضمن اسماً أو صفة أو تاريخاً أو مبلغاً أو رقماً أو مكاناً أو تسليماً أو سداداً أو توقيعاً أو مسؤولية أو سبباً أو إجراءً، طابقها مع موضع محدد في مصدر أصلي. إذا لم تجد سنداً مباشراً، احذف التفصيل أو انسبه بوضوح إلى صاحبه أو صنفه «مسألة تحتاج إلى تحقق»؛ لا تستكمله بالاستنتاج. 3) لا تحوّل القرينة إلى واقعة قطعية: وجود إذن توريد لا يثبت وحده التسليم النهائي أو المطابقة أو التركيب أو التشغيل؛ التوقيع لا يثبت التفويض دون سند؛ الشيك لا يثبت صرفه؛ الفاتورة لا تثبت اعتمادها أو سدادها؛ وعدم وجود محضر أو مستند في الملف لا يثبت عدم وقوع الواقعة. 4) لا تنسب التأخير أو عدم الجاهزية أو عدم التنفيذ إلى طرف بعينه، ولا تقرر الإخلال أو الفسخ أو استحقاق التعويض أو الشرط الجزائي أو بقاء المعدات في حيازة طرف، إلا إذا كان النص التعاقدي والمستند المحدد يثبتان عناصر هذا الاستنتاج. وإلا اذكر ما ثبت فقط وما يلزم للتحقق. 5) افصل دائماً بين: (ثابت بنص مصدر)، (ادعاء منسوب لقائله)، (استنتاج تؤيده قرائن محددة مع بيان حدوده)، و(مسألة غير محسومة تحتاج تحققاً). لا ترفع درجة اليقين عما تسمح به الأوراق. 6) حافظ على الوقائع الجوهرية والتسلسل الزمني والأرقام ذات الأثر، لكن لا تحوّل قائمة المؤشرات الآلية إلى وقائع ولا تكرر التفاصيل غير المؤثرة. لا تسقط واقعة جوهرية لمجرد أنها لا تخدم موقف الموكل. 7) أجرِ مراجعة مصدرية نهائية لكل فقرة: هل يمكن تحديد المستند أو النص الذي يسند كل تفصيل واقعي؟ هل تجاوزت دلالة المستند؟ هل أضفت اسماً أو تاريخاً أو مكاناً أو علاقة سببية أو نتيجة قانونية غير ثابتة؟ صحح ذلك قبل الإخراج. لا تعرض سلسلة التفكير الداخلية؛ أخرج النتيجة القانونية المطلوبة فقط.`;
    const vaultEnforcementInstruction = isDrafting
      ? (hasActualLawyerReference
        ? `[تطبيق النموذج المرجعي عند توافره]\nطبّق النموذج المرجعي الفعلي من خزنة الحساب في بنية المستند وأسلوبه فقط، دون نقل أي وقائع أو أسماء أو تواريخ أو أرقام أو دفوع أو طلبات تخص النموذج.`
        : `[عدم توافر نموذج مرجعي]\nواصل إعداد المستند وفق الأصول المهنية للصياغة القانونية المصرية. لا تدّعِ تطبيق نموذج من الخزانة ولا تتوقف عن الصياغة.`)
      : hasActualLawyerReference
        ? `[تطبيق النموذج المرجعي الفعلي في التفنيد والرد]
النص التالي نموذج فعلي اختير من خزنة المحامي، وليس مجرد وصف آلي لأسلوبه. استخدمه مرجعاً مباشراً لمحاكاة طريقته في الكتابة: بناء الفقرات، تسلسل العرض والحجج، الانتقالات، المصطلحات، الإيقاع، والعناوين حيث تلائم نوع التقرير الحالي. لا تستنسخ وقائع النموذج ولا تنقل أسماء أو تواريخ أو أرقام أو مبالغ أو مستندات أو دفوعاً أو طلبات أو مواد قانونية تخص قضية أخرى. الوقائع والتصنيف والطلبات في النتيجة الحالية يجب أن تستند حصراً إلى مصادر القضية الحالية وتعليمات المحامي. إذا تعارض شكل النموذج مع طبيعة التفنيد الحالي، فحاكِ أسلوب الكتابة دون فرض نوع مستند مختلف.
${vaultContext}`
        : hasLawyerStyleProfile
          ? `[تطبيق أسلوب المحامي المستخلص من الخزنة في التفنيد والرد]
استخدم السمات الأسلوبية المستخلصة التالية في لغة التقرير وبناء الفقرات وترتيب العناوين والانتقالات، مع إبقاء نوع المستند والتصنيف القضائي محكومين بمستندات القضية الحالية. هذه بيانات أسلوب فقط وليست مصدراً للوقائع أو الأحكام أو الطلبات:
${vaultContext}
لا تنقل أي واقعة أو اسم أو تاريخ أو رقم أو دفع أو طلب من أي نموذج. لا تفرض نوع النموذج على الدعوى الحالية.`
          : `[عدم توافر بصمة أسلوب من الخزنة]
استخدم أسلوباً قانونياً مهنياً واضحاً، ولا تدّعِ محاكاة نموذج غير متاح.`;
    const verifiedFinalPrompt = `${finalPrompt}\n\n${sourceVerificationGate}\n\n${vaultEnforcementInstruction}`;

    // Durable sequential deconstruction pipeline: one bounded Gemini request per
    // queue invocation, with each checkpoint returned to the Neon-backed worker.
    if (!isDrafting && taskMode !== 'reply' && String(body?._jobId || '').trim()) {
      let pipelineState: any = { stage: 'extract', chunkIndex: 0, extractions: [] };
      try {
        const rawState = body?._deconstructPipelineState;
        if (typeof rawState === 'string' && rawState.trim()) {
          const parsed = JSON.parse(rawState);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) pipelineState = parsed;
        }
      } catch {
        return res.status(400).json({ error: 'تعذر استعادة نقطة استكمال التفنيد المحفوظة.' });
      }
      const sourceText = String(opponentBriefText || '');
      const chunkSize = 12000;
      const chunks: string[] = [];
      for (let offset = 0; offset < sourceText.length; offset += chunkSize) {
        let end = Math.min(sourceText.length, offset + chunkSize);
        if (end < sourceText.length) {
          const boundary = sourceText.lastIndexOf('\n', end);
          if (boundary > offset + Math.floor(chunkSize * 0.65)) end = boundary;
        }
        chunks.push(sourceText.slice(offset, end));
        offset = end - chunkSize;
      }
      if (!Array.isArray(pipelineState.extractions)) pipelineState.extractions = [];
      const emitCheckpoint = (nextState: any) => {
        res.write(JSON.stringify({
          type: 'yield',
          payload: { _deconstructPipelineState: JSON.stringify(nextState) },
        }) + '\n');
        res.end();
      };
      const writeStageOutput = (text: string) => {
        if (text) res.write(JSON.stringify({ type: 'chunk', text }) + '\n');
      };
      const generationOptions = {
        deadlineAt,
        excludedModels,
        onConnection: typeof body?._onGeminiConnection === 'function' ? body._onGeminiConnection : undefined,
      };

      if (pipelineState.stage === 'extract') {
        const index = Math.max(0, Number(pipelineState.chunkIndex || 0));
        if (index >= chunks.length) {
          pipelineState.stage = 'analyze';
          emitCheckpoint(pipelineState);
          return;
        }
        const extractionPrompt = `[مرحلة استخراج وقائع وادعاءات التفنيد — الجزء ${index + 1} من ${chunks.length}]
اقرأ هذا الجزء وحده قراءة دقيقة، واستخرج في صياغة منظمة ومكثفة:
1) الادعاءات والطلبات المنسوبة لكل طرف.
2) الوقائع والأسماء والتواريخ والأرقام كما وردت حرفياً.
3) المستندات المشار إليها وما يثبته النص فعلاً وما لا يثبته.
4) التناقضات الظاهرة داخل هذا الجزء.
5) نقاط تحتاج إلى تحقق ولا يجوز الجزم بها.
لا تصدر رأياً نهائياً ولا تضف وقائع من خارج النص. احتفظ بإشارات الصفحات أو العناوين إن ظهرت. لا تتجاوز 2200 حرف في الناتج، ولا تكرر التعليمات.
[بيانات الجزء]${chunks[index]}`;
        let output = '';
        await generateDeepLegalResponse(extractionPrompt, (part: string) => { output += part; }, generationOptions);
        if (!output.trim()) throw new Error('لم تنتج مرحلة استخراج المستندات نتيجة صالحة.');
        pipelineState.extractions[index] = output.trim().slice(0, 10000);
        pipelineState.chunkIndex = index + 1;
        if (pipelineState.chunkIndex < chunks.length) {
          emitCheckpoint(pipelineState);
          return;
        }
        pipelineState.stage = 'analyze';
        emitCheckpoint(pipelineState);
        return;
      }

      if (pipelineState.stage === 'analyze') {
        const batchSize = 4;
        const index = Math.max(0, Number(pipelineState.analysisIndex || 0));
        const batchCount = Math.min(batchSize, Math.max(0, pipelineState.extractions.length - index));
        const batch = pipelineState.extractions.slice(index, index + batchCount)
          .map((value: string, offset: number) => `[ملخص الجزء ${index + offset + 1}]\n${String(value || '')}`)
          .join('\n\n');
        const analysisPrompt = `[مرحلة التحليل القانوني المقارن — دفعة ${Math.floor(index / batchSize) + 1}]
ادمج الدفعة الجديدة في سجل تحليل القضية المحفوظ من الدفعات السابقة. لا تسقط واقعة جوهرية أو ادعاءً أو تاريخاً أو رقماً أو مستنداً مؤثراً. عند التكرار وحّد المعلومة مع الحفاظ على مصدرها. ميّز بين الثابت والادعاء والاستنتاج وما يحتاج تحققاً. اربط كل ادعاء جوهري بدليله وحدود دلالته ووجه التناقض أو القصور والرد المحتمل. لا تخترع وقائع أو نصوصاً قانونية. أخرج سجلاً تحليلياً محدثاً ومكثفاً لا يتجاوز 16000 حرف.
[سجل التحليل المحفوظ من الدفعات السابقة]
${String(pipelineState.analysisLedger || '').slice(0, 14000)}
[الدفعة الجديدة من نتائج استخراج المستند]
${batch}
[سياق القضية الإضافي]
${String(additionalFacts || '').slice(0, 3500)}
${String(defenses || '').slice(0, 2000)}
${String(requests || '').slice(0, 2000)}
${String(caseAnalysisContext || '').slice(0, 3500)}
[بيانات القضية]
المحكمة: ${String(courtType || '')} | طبيعة الدعوى: ${String(caseNature || '')} | موقفنا: ${String(ourPosition || '')} | الخصم: ${String(opponentName || '')} | رقم الدعوى: ${String(caseNumber || '')}
[ملف القضية المنظم — مقتطف محدود]
${caseContextText.slice(0, 9000)}
[ملف القرار الاستراتيجي]
${String(legalStrategy.context || '').slice(0, 5000)}
[تعليمات المحامي]
${String(customInstructions || '').slice(0, 2000)}
${workTypeInstruction}
${judicialSystemClassificationInstruction}`;
        let output = '';
        await generateDeepLegalResponse(analysisPrompt, (part: string) => { output += part; }, generationOptions);
        if (!output.trim()) throw new Error('لم تنتج دفعة التحليل القانوني نتيجة صالحة.');
        pipelineState.analysisLedger = output.trim().slice(0, 18000);
        pipelineState.analysisIndex = index + batchCount;
        if (pipelineState.analysisIndex < pipelineState.extractions.length) {
          emitCheckpoint(pipelineState);
          return;
        }
        pipelineState.analysis = pipelineState.analysisLedger;
        delete pipelineState.analysisLedger;
        delete pipelineState.analysisIndex;
        pipelineState.stage = 'strategy';
        emitCheckpoint(pipelineState);
        return;
      }

      if (pipelineState.stage === 'strategy') {
        const strategyPrompt = `[مرحلة بناء الاستراتيجية القانونية — بعد اكتمال التحليل المقارن]
حوّل التحليل إلى خطة عمل عملية للمحامي، دون إعادة سرد المستندات. حدد: الإجراء الأنسب وهدفه، ترتيب أقوى الدفوع والردود بحسب الأثر، المستندات التي يجب طلبها أو مراجعتها، المخاطر ونقاط الضعف لدى الطرفين، وما يجب استبعاده لعدم كفاية الدليل. ميّز بين الطلبات الإلزامية التي حددها المحامي وأي مقترحات تحتاج اعتماده. لا تكتب متن مستند قضائي. لا تضف واقعة أو نصاً قانونياً غير وارد أو متحقق.
[التحليل المرحلي]
${String(pipelineState.analysis || '').slice(0, 30000)}
[توجيهات المحامي]
${String(customInstructions || '').slice(0, 3000)}
[نوع العمل المحدد]
${workTypeInstruction}
[ملف القرار الاستراتيجي]
${String(legalStrategy.context || '').slice(0, 8000)}`;
        let output = '';
        await generateDeepLegalResponse(strategyPrompt, (part: string) => { output += part; }, generationOptions);
        if (!output.trim()) throw new Error('لم تنتج مرحلة بناء الاستراتيجية القانونية نتيجة صالحة.');
        pipelineState.strategy = output.trim().slice(0, 18000);
        pipelineState.stage = 'compose';
        emitCheckpoint(pipelineState);
        return;
      }

      if (pipelineState.stage === 'compose') {
        const selectedReference = String(vaultContext || '').slice(0, 12000);
        const finalSequentialPrompt = `[المرحلة النهائية — إعداد تقرير التفنيد القانوني]
أعد تقرير التفنيد النهائي الكامل بناءً على التحليل المرحلي أدناه. حافظ على الوقائع الجوهرية، ولا تكرر أو تتعارض مع النتائج. ابدأ بخلاصة الرأي القانوني ثم نوع العمل القضائي المقابل المقترح، ثم التحليل والدفوع والاستراتيجية والنواقص. لا تكتب متن المستند القضائي النهائي في مرحلة التفنيد. أخرج التوصية داخل [[AMIN_STRATEGY]] ثم التقرير داخل [[AMIN_DOCUMENT]]، وأدرج حقول النقل المنظمة المطلوبة حرفياً. لا تعرض التفكير الداخلي.
[التحليل المرحلي المحفوظ]
${String(pipelineState.analysis || '').slice(0, 36000)}
[الاستراتيجية القانونية المرحلية المحفوظة]
${String(pipelineState.strategy || '').slice(0, 18000)}
[مرجع أسلوب المحامي الفعلي — أسلوب وبنية فقط، لا تنقل وقائع أو أسماء أو تواريخ أو أرقام أو طلبات]
${selectedReference}
[سياق التكليف]
${String(customInstructions || '').slice(0, 3000)}
${workTypeInstruction}
${transferOutputInstruction}
${decisionBindingInstruction}
${sourceVerificationGate}
[ضوابط مرجع الخزنة] استخدم مقتطف النموذج المرجعي الوارد أعلاه لمحاكاة أسلوب المحامي وبناء الفقرات والانتقالات فقط. لا تنقل منه وقائع أو أسماء أو تواريخ أو أرقاماً أو دفوعاً أو طلبات تخص قضية أخرى.`;
        let output = '';
        await generateDeepLegalResponse(finalSequentialPrompt, (part: string) => { output += part; writeStageOutput(part); }, {
          ...generationOptions,
          resumeText: typeof body?._resumePartialText === 'string' ? body._resumePartialText : '',
        });
        if (!output.trim()) throw new Error('لم تنتج المرحلة النهائية تقرير تفنيد صالحاً.');
        await consumeOperation(req, 'gemini-operation');
        res.write(JSON.stringify({ type: 'done' }) + '\n');
        return res.end();
      }
      return res.status(409).json({ error: 'مرحلة التفنيد المحفوظة غير معروفة؛ لم تتم إعادة تشغيل مرحلة سابقة.' });
    }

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
        await generateDeepLegalResponse(verifiedFinalPrompt, writeChunk, { deadlineAt, resumeText: typeof body?._resumePartialText === 'string' ? body._resumePartialText : '', excludedModels, onConnection: typeof body?._onGeminiConnection === 'function' ? body._onGeminiConnection : undefined });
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

    const resultText = await generateDeepLegalResponse(verifiedFinalPrompt, undefined, { deadlineAt, excludedModels, onConnection: typeof body?._onGeminiConnection === 'function' ? body._onGeminiConnection : undefined });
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
