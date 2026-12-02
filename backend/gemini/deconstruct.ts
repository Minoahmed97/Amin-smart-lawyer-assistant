import { generateDeepLegalResponse } from './counter-brief.ts';

import { enforceAiCooldown, consumeOperation } from '../auth.ts';
import { rateLimit, limitBodyString } from '../security.ts';
import { prepareLegalStrategy } from './legal-strategy.ts';
const LARGE_CASE_CONTEXT_THRESHOLD = 150000;
const LARGE_CASE_CONTEXT_MAX = 600000;
const LARGE_CASE_CONTEXT_CHUNK_SIZE = 28000;
const LARGE_CASE_CONTEXT_OVERLAP = 1200;

/**
 * Prepares oversized case files for the existing deconstruction request.
 * The source is never truncated: overlapping source fragments are processed
 * sequentially through the existing Gemini generation/key-rotation service,
 * then their evidence indexes are attached to the final deconstruction prompt.
 */
async function prepareLargeCaseContext(contextText: string): Promise<string> {
  if (contextText.length <= LARGE_CASE_CONTEXT_THRESHOLD) return contextText;
  if (contextText.length > LARGE_CASE_CONTEXT_MAX) {
    const error: any = new Error(
      'ملف القضية كبير جدًا لمعالجته في طلب واحد. لم يتم حذف أو قص أي جزء من الملف؛ قسّم المستندات داخل ملف القضية إلى دفعات أصغر ثم أعد التفكيك.',
    );
    error.statusCode = 413;
    throw error;
  }

  const chunks: string[] = [];
  let start = 0;
  while (start < contextText.length) {
    const end = Math.min(contextText.length, start + LARGE_CASE_CONTEXT_CHUNK_SIZE);
    chunks.push(contextText.slice(start, end));
    if (end >= contextText.length) break;
    start = Math.max(start + 1, end - LARGE_CASE_CONTEXT_OVERLAP);
  }

  const evidenceIndexes: string[] = [];
  for (let index = 0; index < chunks.length; index += 1) {
    const chunkPrompt = [
      '[مهمة تجهيز سياق ملف قضية كبير — جزء من المصدر الأصلي]',
      `الجزء ${index + 1} من ${chunks.length}. هذا مقتطف متداخل من ملف القضية بصيغة JSON وقد يبدأ أو ينتهي داخل حقل؛ لا تفترض اكتمال بنية JSON.`,
      'استخرج فهرس أدلة ووقائع دقيقًا من هذا الجزء فقط. حافظ على كل اسم وصفة وتاريخ ومبلغ ورقم دعوى/مستند/مادة/حكم وطلب وإقرار وواقعة وتناقض ومعلومة إجرائية يمكن تمييزها. احتفظ بالاقتباسات القصيرة الحاسمة حرفيًا، وحدد عنوان/نوع المادة أو النتيجة وسياقها متى ظهر. لا تضف معلومات، ولا تعتبر التكرار واقعة جديدة، ولا تسقط معلومة لمجرد أنها تبدو هامشية. اذكر بوضوح إن كان المقتطف مبتورًا أو غير كافٍ لتحديد السياق.',
      '[المصدر — لا تتجاهل أي سطر]',
      chunks[index],
      '[نهاية الجزء]',
    ].join('\n');

    const extracted = await generateDeepLegalResponse(chunkPrompt);
    if (!extracted || !extracted.trim()) {
      throw new Error(`تعذر تجهيز الجزء ${index + 1} من ملف القضية؛ لم يبدأ التفكيك النهائي حتى لا تُهمل بيانات.`);
    }
    evidenceIndexes.push(
      `[فهرس الأدلة المستخرج من الجزء ${index + 1}/${chunks.length}]\n${extracted.trim()}`,
    );
  }

  return [
    '[ملف القضية الأصلي تجاوز حد السياق المباشر؛ تمت معالجته على أجزاء متداخلة دون اقتطاع المصدر قبل التحليل.]',
    '[بيانات المصدر الخام محفوظة في ملف القضية الأصلي. الفهارس التالية تجهيز للسياق وليست بديلاً عن الرجوع إلى المستند الأصلي عند التحقق.]',
    ...evidenceIndexes,
  ].join('\n\n');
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
    limitBodyString(caseContext, LARGE_CASE_CONTEXT_MAX, 'ملف القضية');
    limitBodyString(caseAnalysisContext, 150000, 'سياق التحليل القانوني السابق');
    let caseContextText = '';
    if (typeof caseContext === 'string' && caseContext.trim()) {
      try {
        const parsedCaseContext = JSON.parse(caseContext);
        if (!parsedCaseContext || typeof parsedCaseContext !== 'object' || Array.isArray(parsedCaseContext)) {
          throw new Error('invalid case context');
        }
        caseContextText = JSON.stringify(parsedCaseContext);
        caseContextText = await prepareLargeCaseContext(caseContextText);
      } catch {
        return res.status(400).json({ error: 'بيانات ملف القضية المرسلة إلى التفنيد غير صالحة.' });
      }
    }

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

    const workTypeInstruction =
      judicialWorkType && judicialWorkType.trim()
        ? `- نوع المستند المقابل المطلوب من المحامي: "${judicialWorkType.trim()}". التزم بهذا النوع ولا تستبدله بنوع آخر.`
        : `- حدّد بذكاء نوع المستند القضائي الأنسب للرد على المستند محل الفحص، مثل مذكرة رد/دفاع، عريضة أو صحيفة دعوى، صحيفة طعن، حافظة مستندات، إنذار، تعقيب، أو غير ذلك بحسب الوقائع والطلبات. لا تفترض أن الرد يجب أن يكون مذكرة دفاع.`;

    const taskModeInstruction = taskMode === 'reply'
      ? 'مهمة الرد على المستندات فقط: افحص المستند والسياق بالقدر اللازم ثم اكتب الرد القضائي الكامل المناسب بصيغة مستند جاهز للمراجعة، دون إخراج تقرير تفنيد مطول أو أقسام تحليل منفصلة. اربط الرد بالوقائع والأدلة المتاحة ولا تضف طلبات أو دفوعاً غير مسندة.'
      : 'مهمة التفنيد: أخرج تقرير التفنيد والتحليل الشامل ثم المذكرة المقابلة المقترحة وفق تنسيق التقرير المعتاد.';

    const deconstructPrompt = `[المعاون القانوني الاستراتيجي — ملف القرار]:\n${legalStrategy.context}\n[نوع المهمة: ${taskMode === 'reply' ? 'الرد على المستندات' : 'التفنيد'}]: ${taskModeInstruction}\n[مهمة تفكيك المستند وإعداد الرد القانوني المناسب — فحص شامل]: ${workTypeInstruction} ${courtType ? `- المحكمة: ${courtType}` : ''} ${caseNature ? `- طبيعة الدعوى: ${caseNature}` : ''} ${ourPosition ? `- موقفنا: ${ourPosition}` : ''} ${additionalFacts ? `- وقائع وأدلة إضافية لصالحنا: ${additionalFacts}` : ''} ${caseContextText ? `\n[ملف القضية النشط — بيانات ومواد ومستندات وتحليلات سابقة]:\n${caseContextText}\nاربط كل ادعاء في مذكرة الخصم بالوقائع والمستندات ذات الصلة في هذا الملف. ميّز الثابت عن الاستنتاج وما يحتاج تحققاً، ولا تفترض أن غياب معلومة يثبت عدم وجودها.` : ''} ${vaultContext ? `\n[خزانة المحامي — أسلوب وبنية فقط، لا تستورد منها وقائع]:\n${vaultContext}\n` : ''} ======================================== نص مذكرة الخصم المراد تفكيكها بالكامل: ======================================== ${opponentBriefText} ======================================== نفّذ أولاً فحصاً داخلياً كاملاً ثم أخرج النتيجة مباشرة. اللغة الإلزامية للإخراج هي العربية الفصحى القانونية فقط؛ لا تستخدم الصينية أو اليابانية أو الكورية أو أي أحرف غير عربية إلا الأرقام والاختصارات الأجنبية التي تظهر في المستند الأصلي عند الضرورة. حافظ على النص العربي المقدم كما هو ولا تحوّله إلى لغة أخرى. بعد الخلاصة مباشرة اكتب سطراً واضحاً بعنوان «نوع العمل القضائي المقابل المقترح:» ثم اذكر نوع المستند الذي ينبغي صياغته بناءً على الفحص. إذا حدد المحامي نوعاً صراحةً فاذكره كما هو والتزم به. يجب أن تظل «طبيعة الدعوى» منفصلة عن «نوع المستند المقابل». يجب أن تكون أول فقرة بعنوان «خلاصة الرأي القانوني» وألا تتجاوز خمسة أسطر، وتلخص النتيجة القانونية العملية في القضية بوضوح وعقلانية. بعد الخلاصة أكمل التقرير التفصيلي كاملاً دون اختصار. ابدأ في صلب الموضوع دون تحية أو تعريف بنفسك أو عبارات تمهيدية، ولا تضع خاتمة إنشائية أو عبارات وداع. لا تجعل «الأسانيد القانونية» عنواناً مستقلاً؛ أدخل القواعد والمواد والمبادئ القانونية داخل التحليل والرد في مواضعها الطبيعية. لا تستخدم لغة اختصامية أو هجومية، ووازن بين قوة موقف الموكل وقوة موقف الخصم. ثم يتضمن التقرير، بحسب ما ينطبق: 1- ملخص القضية ومحل النزاع والطلبات الفعلية. 2- تفكيك ادعاءات الخصم نقطة نقطة، مع سند كل ادعاء ومدى ثبوته. 3- مقارنة أقوال الخصم بالمستندات والوقائع والتواريخ وكشف التناقضات. 4- أخطاء أو سوء تطبيق القانون، مع عدم ذكر نص أو حكم غير متحقق منه. 5- قصور الإثبات ونقاط الضعف في حجية أو دلالة المستندات، مع التمييز بين العيب الثابت والاحتمال الذي يحتاج تحققاً. 6- الدفوع الشكلية والإجرائية والموضوعية المحتملة متى كانت مرتبطة. 7- نقاط القوة والضعف لدى موكلنا ولدى الخصم. 8- الثغرات الخفية أو النقاط التي قد يغفلها القارئ السريع. 9- ترتيب أقوى الردود والدفاعات حسب الأثر والأولوية، مع ذكر المستند أو الواقعة التي تدعم كل رد. 10- النقاط التي تحتاج مستنداً أو معلومة إضافية قبل الجزم. 11- استراتيجية الرد النهائية. 12- المذكرة المقابلة المقترحة، مكتوبة بأسلوب المحامي في الخزانة، دون استيراد وقائع من النموذج الاسترشادي. قبل اعتماد أي رد، أنشئ لكل ادعاء جوهري في مذكرة الخصم رابطة واضحة بين: نص الادعاء أو معناه، والمستند أو الواقعة التي يستند إليها، وما يثبته الدليل فعلاً وما لا يثبته، ووجه القصور أو التناقض إن كان ثابتاً، ثم الرد القانوني المقترح والدليل الذي يسنده. ميّز صراحةً بين العيب الثابت والاحتمال الذي يحتاج فحص أصل المستند أو مستنداً مكملاً؛ لا تصف مستنداً بالتزوير أو البطلان أو عدم الحجية دون أساس ظاهر. قيود صارمة على الدفوع والأخطاء والثغرات: لا تذكر أي دفع أو ثغرة أو خطأ إجرائي/موضوعي على أنه قائم إلا إذا استند إلى واقعة محددة أو مستند مرفق فعلاً في سياق القضية الحالية، مع بيان موضعه أو تاريخه أو نصه كلما كان ذلك متاحاً، وشرح ما الذي يثبته تحديداً وأثره القانوني. اربط كل نقطة بهذه السلسلة: (الواقعة أو النص المستندي المحدد) ← (وجه المخالفة أو التناقض) ← (الأثر القانوني) ← (الرد أو الدفع المدعوم). لا تدرج دفوعاً نمطية لمجرد أنها شائعة؛ فلا تفترض عدم الاختصاص أو عدم القبول أو فوات ميعاد أو بطلان إعلان أو انعدام صفة/مصلحة أو تزويراً أو بطلان مستند إلا إذا كانت الأوراق تتضمن دليلاً محدداً يسند ذلك. لا تعتبر عدم إرفاق مستند دليلاً قاطعاً على عدم وجوده، ولا تحوّل احتمالاً أو سؤال تحقق إلى دفع ثابت. راجع التواريخ والأرقام وتسلسل الإجراءات ومواعيدها والمقارنة بين أقوال الأطراف والمستندات، لكن لا تقرر خطأً زمنياً أو إجرائياً دون بيانات كافية وقاعدة قانونية يمكن التحقق منها؛ وإلا صنّفه بوضوح كنقطة تحتاج تحققاً ولا تقدمه كدفع. ميّز بين (ثابت من الأوراق)، و(استنتاج تدعمه قرائن محددة)، و(نقطة تحتاج مستنداً أو تحققاً)، واستبعد أي نقطة لا يسندها دليل فعلي. إذا لم تجد دفوعاً جوهرية إضافية قوية ومدعومة بالأوراق، اكتب حرفياً: «لا توجد دفوع جوهرية إضافية بناءً على الأوراق المتاحة». لا تنشئ دفوعاً لإكمال القائمة أو لإرضاء المستخدم؛ الدقة والامتناع عن التخمين أهم من عدد الدفوع. لا تكتفِ بالتلخيص ولا تعتبر المهمة مكتملة قبل مراجعة شاملة للملف والنتيجة. تنسيق إخراج إلزامي: أخرج أولاً توصية مهنية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]] تتضمن الإجراء الأنسب وسببه وأهم نقطة تركيز والمخاطر أو المعلومات الناقصة والخطوة التالية، دون عرض سلسلة التفكير الداخلية. ثم أخرج تقرير التفكيك والرد المقابل كاملاً بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. يجب أن تبقى التوصية خارج التقرير والمذكرة المقابلة، ولا تكرر العلامات داخل النص.`;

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

[ضوابط الصياغة]
- اكتب المستند كاملاً، لا تقريراً عاماً ولا ملخصاً ولا خطة فقط.
- ابدأ مباشرة بديباجة المستند المناسبة، دون تحية أو مقدمة محادثية.
- اربط كل حجة بالواقعة والدليل والقاعدة القانونية والتطبيق والنتيجة.
- لا تختلق مواد قانونية أو أحكاماً أو أرقام طعون أو تواريخ أو مستندات. إذا لم يكن السند متحققاً، صغ القاعدة دون رقم أو اذكر ضرورة التحقق.
- التزم بالطلبات التي حددها المحامي ولا تضف طلباً قضائياً جديداً.
- لا تنقل وقائع من الخزانة. نوع المستند وأصوله القانونية ووقائع القضية الحالية هي التي تحدد بنيته.
- لا تكشف التفكير الداخلي ولا تضع خاتمة إنشائية.

[تنسيق الإخراج]
أخرج توصية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]]، ثم المستند كاملاً وحده بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. لا تخلط التوصية بمتن المستند.` : '';
    const prompt = isDrafting ? draftingPrompt : deconstructPrompt;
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
