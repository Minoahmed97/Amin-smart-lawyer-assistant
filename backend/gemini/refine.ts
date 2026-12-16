import { generateDeepLegalResponse } from './counter-brief.ts';

import { enforceAiCooldown, consumeOperation } from '../auth.ts';
import { rateLimit, limitBodyString } from '../security.ts';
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
    const { draftText, enhancementType, vaultContext, caseContext, operationMode, editorCommand, selectedText, referenceText } = body || {};

    if (!draftText || !draftText.trim()) {
      return res.status(400).json({ error: 'يرجى تقديم نص المسودة المراد تدقيقها.' });
    }

    rateLimit(req, 'gemini-refine', 8, 10 * 60 * 1000);
    await enforceAiCooldown(req);

    limitBodyString(draftText, 200000, 'المسودة');
    limitBodyString(vaultContext, 30000, 'سياق الخزانة');
    limitBodyString(caseContext, 28000, 'سياق القضية المرتبط بالمسودة');
    limitBodyString(editorCommand, 10000, 'أمر المحرر');
    limitBodyString(selectedText, 120000, 'النص المحدد في المحرر');
    limitBodyString(referenceText, 120000, 'المستند المرجعي');

    if (operationMode === 'editor') {
      if (typeof editorCommand !== 'string' || !editorCommand.trim()) {
        return res.status(400).json({ error: 'اكتب الأمر المطلوب تنفيذه على المستند.' });
      }
      const hasSelection = typeof selectedText === 'string' && selectedText.trim().length > 0;
      const editorPrompt = `[محرر المستندات الذكي — تنفيذ أمر تحرير محدد]
المستند المفتوح كاملاً:
${draftText}
${hasSelection ? `
النص المحدد وحده والمصرح بتغييره:
<<<SELECTED_TEXT>>>
${selectedText}
<<<END_SELECTED_TEXT>>>
` : ''}
${typeof referenceText === 'string' && referenceText.trim() ? `
المستند المرجعي المرفق — مرجع لمحاكاة أسلوب الكتابة والبنية والتنسيق المرئي معاً:
<<<REFERENCE_DOCUMENT_TEXT_AND_LAYOUT>>>
${referenceText}
<<<END_REFERENCE_DOCUMENT_TEXT_AND_LAYOUT>>>
` : ''}
أمر المحامي:
${editorCommand.trim()}

قواعد التنفيذ:
- عند وجود نص محدد، أخرج النص البديل لهذا الجزء فقط، دون إعادة المستند كله أو إضافة شرح.
- عند عدم وجود تحديد، أخرج المستند كاملاً بعد تنفيذ الأمر.
- لا تغيّر أي جزء خارج نطاق الأمر أو التحديد.
- حافظ على الوقائع والأسماء والتواريخ والأرقام والطلبات، ولا تخترع مواد أو أحكاماً أو أرقام طعون.
- إذا تعذر التيقن من مرجع قانوني، ضع تنبيهاً بأنه يحتاج إلى تحقق بدلاً من اختلاقه.
- عند إرفاق نموذج DOCX، حلّل بنيته المرئية لا أسلوب عباراته فقط: ترتيب الأقسام والعناوين، الجداول، تقسيمات الصفحة، الإطارات والمربعات، الخطوط الفاصلة، الحدود والتظليل، المسافات والمحاذاة والقوائم.
- أعد بناء العناصر المرئية الموجودة في النموذج متى أمكن وبنفس ترتيبها ووظيفتها؛ لا تضف أشكالاً غير موجودة فيه ولا تسقط الأشكال الموجودة فيه.
- إذا احتوى النموذج على جدول أو مربع أو إطار أو خط فاصل أو تقسيم داخل خلايا، فأخرج HTML فعلياً يحافظ عليه باستخدام table/tr/td/th أو div/p مع inline CSS آمن مثل border وpadding وmargin وtext-align وbackground-color وwidth وfont-weight. لا تكتفِ بوصفه نصياً.
- أخرج الناتج بصيغة HTML فقط، دون Markdown أو أسوار كود، مع استخدام العناصر الدلالية والتنسيق inline، وبنية مماثلة للنموذج المرجعي مع استبدال المحتوى ببيانات القضية الحالية.
- انقل من النموذج المرجعي القالب والتنظيم والتنسيق فقط، ولا تنقل بيانات قضاياه أو أطرافه أو وقائعه أو طلباته إلى المستند الحالي إلا إذا طلب المحامي صراحة ذلك.
- لا تعرض سلسلة التفكير أو مقدمة محادثية أو علامات إخراج خاصة.
أخرج النص المطلوب إدراجه في المحرر فقط.`;
      if (body?.stream === true) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
        res.write(JSON.stringify({ type: 'start' }) + '\n');
        const heartbeat = setInterval(() => { if (!res.writableEnded) res.write(JSON.stringify({ type: 'keepalive' }) + '\n'); }, 5000);
        let streamedAny = false;
        try {
          await generateDeepLegalResponse(editorPrompt, (chunk) => {
            if (!chunk) return;
            streamedAny = true;
            res.write(JSON.stringify({ type: 'chunk', text: chunk }) + '\n');
          });
          if (!streamedAny) throw new Error('لم يُنتج Gemini تعديلاً صالحاً.');
          await consumeOperation(req, 'gemini-operation');
          res.write(JSON.stringify({ type: 'done' }) + '\n');
          return res.end();
        } catch (error: any) {
          if (!res.writableEnded) { res.write(JSON.stringify({ type: 'error', error: error?.message || 'تعذر تعديل المستند.' }) + '\n'); return res.end(); }
          return;
        } finally { clearInterval(heartbeat); }
      }
      const edited = await generateDeepLegalResponse(editorPrompt);
      if (!edited.trim()) throw new Error('لم يُنتج Gemini تعديلاً صالحاً.');
      const usage = await consumeOperation(req, 'gemini-operation');
      return res.json({ result: edited, remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
    }

    const refinementDossier = await prepareLegalIntelligenceReport(
      'تدقيق وتحسين مسودة المستند القضائي مع الحفاظ على جميع الوقائع والطلبات والبنية',
      [
        { label: 'المسودة القانونية الحالية', text: draftText },
        ...(typeof caseContext === 'string' && caseContext.trim() ? [{ label: 'سياق القضية', text: caseContext }] : []),
        ...(typeof vaultContext === 'string' && vaultContext.trim() ? [{ label: 'خزانة المحامي — بصمة أسلوب فقط', text: vaultContext }] : []),
      ],
    );

    const typePrompts: Record<string, string> = {
      moreDecisive: 'اجعل الصياغة أكثر حسماً وقوة قانونية مع تعزيز العبارات القضائية الصارمة.',
      addPrecedents: 'راجع الحاجة إلى مبادئ وأحكام قضائية مصرية مؤيدة، ولا تضف أي حكم أو رقم طعن إلا إذا كان متحققاً؛ وإلا ضع تنبيهاً للتحقق.',
      addProceduralDefenses: 'افحص الدفوع الشكلية والإجرائية ذات الصلة فقط، ولا تضف أي دفع (مثل عدم القبول أو الاختصاص أو المواعيد) إلا إذا كان له سند محدد ظاهر في المسودة أو سياق القضية؛ لا تنشئ قائمة افتراضية لمجرد استكمال المهمة.',
      auditCheck: 'أجرِ مراجعة ثانية مستقلة وشاملة للمسودة بعد الصياغة: تدقيق لغوي ونحوي وإملائي وعلامات ترقيم، ثم تدقيق قانوني للوقائع والدفوع والتكييف والتطبيق والأسانيد واتساق الأسباب مع الطلبات، مع التحقق الخارجي من كل مادة قانونية محددة وردت أو يلزم الاستناد إليها باستخدام البحث القانوني المتاح. صحح ما يثبت خطؤه في النسخة النهائية، ولا تخترع نصاً أو رقماً أو حكماً أو مصدراً. أخرج تقرير المراجعة منفصلاً عن المستند، ثم النسخة الكاملة المصححة، ثم تقرير JSON لمطابقة نصوص المواد ومصادرها.',
    };

    const prompt = `[تدقيق ومراجعة قانونية عميقة للمسودة القضائية]: الهدف المطلوب: [${typePrompts[enhancementType] || 'تحسين الصياغة'}] ======================================== [تقرير العقل القانوني المنظم للمسودة وسياق القضية وبصمة المحامي]:\n${refinementDossier}\n======================================== لا تكتفِ بالتحسين اللغوي. افحص المسودة نقطة نقطة بحثاً عن: - واقعة أو مستند أو دفع أو طلب مؤثر تم إغفاله. - تناقض بين الوقائع والأسباب والطلبات. - قفزة منطقية أو افتراض غير ثابت. - ضعف في التكييف أو في تسلسل الواقعة ← الدليل ← القاعدة القانونية ← التطبيق ← النتيجة. - دفع إجرائي أو شكلي أو موضوعي مرتبط لم يُفحص. - استناد إلى مادة أو حكم أو رقم طعن غير مؤكد. - طلبات لا تتفق مع الأسباب. - مواضع تحتاج معلومة أو مستنداً إضافياً. أصلح ما يمكن إصلاحه اعتماداً على النص والمعلومات المتاحة فقط، ولا تخترع وقائع أو مستندات أو أحكاماً. لا تضف دفعاً أو ثغرة أو خطأً إجرائياً/موضوعياً إلا إذا أمكن ربطه بواقعة أو مستند محدد في المسودة أو سياق القضية وبيان أثره؛ لا تفترض فوات ميعاد أو بطلان إعلان أو عدم اختصاص أو عدم قبول أو انعدام صفة/مصلحة أو تزويراً بلا سند فعلي. إذا كانت هناك علامة محددة تحتاج مراجعة، فاذكرها كنقطة تحقق لا كدفع ثابت. إذا كان التعديل يتطلب تحققاً خارجياً، ضع تنبيهاً واضحاً بدلاً من الاختلاق. في الطلبات الختامية خصوصاً: لا تؤلف طلبات جديدة لمجرد أن صياغتها تبدو قانونية. اربط كل طلب بالوقائع والدفوع والأسباب والنتيجة الموجودة في المسودة وبأي طلب أصلي أدخله المحامي. احذف أو عدّل فقط ما ثبت أنه غير متسق مع المسودة، ولا تضف طلباً جديداً بلا سند. قبل الإخراج افحص كل طلب: ما سببه في جسم المذكرة؟ وهل يتفق مع النتيجة؟ وهل أغفل طلب أصلي واضح؟ أخرج النسخة القانونية المحسنة كاملة دون تحية أو عبارات من نوع «بصفتي مستشاراً». حافظ على ديباجة المحامي وترويته واسمه واسم مكتبه وأي عناصر ثابتة من بصمته إذا كانت واضحة في المسودة أو سياق الخزنة، ولا تحذفها باعتبارها بيانات قديمة؛ احذف فقط بيانات القضية القديمة غير التابعة للقضية الحالية. لا تحذف نقطة مؤثرة لمجرد الاختصار، ولا تطِل أو تكرر ما لا يحتاج إلى تفصيل. لا تعتبر النسخة مكتملة إذا توقفت قبل نهاية المذكرة أو قبل الطلبات الختامية؛ أخرج المستند كاملاً من أوله إلى آخره، وحافظ على الأقسام الجوهرية حتى لو كانت المسودة طويلة. اجعل مقدار الشرح والتحليل متناسباً مع أهمية وتعقيد النقطة: المختصر حين يكون كافياً، والتفصيل حين يكون ضرورياً للفهم والإثبات والتطبيق. لا تضع «الأسانيد القانونية» أو «السند القانوني» كعنوان مستقل؛ أدخل القواعد القانونية في موضعها الطبيعي داخل الحجة. حافظ على بنية المستند اللازمة لنوعه، لكن أزل المقدمات والنهايات الإنشائية الزائدة. قبل اعتماد النسخة النهائية، طابقها مع بيانات القضية الحالية وتعليمات المحامي: لا تغيّر نوع الدعوى أو العمل القضائي، ولا تنقل أسماء أو أرقام قضايا أو تواريخ أو وقائع من نموذج سابق، ولا تستبدل طلباً أصلياً بطلب آخر. تحقّق من أن كل واقعة جوهرية ودفع وطلب وارد في المدخلات عولج أو أُشير بوضوح إلى سبب تعذر معالجته، وأن أي إضافة مقترحة غير مفوض بها تظهر في تنبيه منفصل ولا تندمج في الطلبات الختامية. بعد الفحص اكتب النسخة القانونية المحسنة كاملة، مع الحفاظ على المعنى الصحيح للمسودة وعدم حذف نقطة مؤثرة، ثم راجعها داخلياً مرة أخيرة قبل الإخراج. لا تكتفِ بذكر الأخطاء: صحح الأخطاء اللغوية التي لا تغير المعنى، وصحح الخلل القانوني فقط إذا كان التصحيح ثابتاً من الوقائع والمصدر الموثوق؛ وما لا يمكن حسمه اذكره في تقرير المراجعة كنقطة تحتاج مستنداً أو تحققاً ولا تملأه بالتخمين. لا تغيّر طلبات المحامي أو توسعها. تنسيق إخراج إلزامي: أخرج أولاً تقرير مراجعة مهني واضح داخل [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]]، مقسماً إلى (1) الملاحظات اللغوية وما تم تصحيحه، (2) الملاحظات القانونية وما تم تصحيحه، (3) النواقص والمخاطر التي لم يمكن حسمها، (4) ملخص التحقق من المواد والمصادر. لا تعرض سلسلة التفكير الداخلية. هذا التقرير ليس جزءاً من المستند. بعده أخرج النسخة القانونية الكاملة بعد التصحيح بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. وبعد إغلاق المستند مباشرة أخرج تقرير تحقق المواد القانونية بين [[AMIN_STATUTE_VERIFICATION_REPORT]] و[[/AMIN_STATUTE_VERIFICATION_REPORT]] بصيغة JSON صالحة فقط: {\"version\":1,\"results\":[{\"law\":\"اسم التشريع\",\"article\":\"رقم المادة\",\"status\":\"verified|mismatch|unverified\",\"citedTexts\":[\"النص أو الإحالة محل الفحص\"],\"sourceText\":\"النص الذي أمكن استخراجه من المصدر\",\"sourceUrl\":\"رابط مباشر وصل إليه البحث فعلاً\",\"sourceLabel\":\"اسم المصدر\",\"reason\":\"سبب التصنيف وحدود التحقق\"}],\"error\":\"سبب تعذر التحقق أو فراغ عند عدم وجوده\"}. لا تضع رابطاً أو نصاً أو مصدراً لم يصل إليه البحث فعلاً. إذا لم يتوفر بحث خارجي أو لم يمكن الوصول إلى مصدر موثوق، اجعل حالة كل إحالة غير متحقق منها واكتب السبب صراحةً. إذا لم توجد إحالات قانونية محددة، أخرج results فارغة ووضح ذلك في error. لا تضع أي نص بعد تقرير JSON سوى علامة الاكتمال الداخلية التي يضيفها النظام. اكتب العلامات كما هي تماماً ولا تكررها داخل المستند.`;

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
        await generateDeepLegalResponse(prompt, writeChunk, { legalResearch: enhancementType === 'auditCheck' });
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

    const resultText = await generateDeepLegalResponse(prompt, undefined, { legalResearch: enhancementType === 'auditCheck' });
    if (!resultText.trim()) throw new Error('لم تُنتج خدمة الذكاء الاصطناعي نتيجة صالحة.');
    const usage = await consumeOperation(req, 'gemini-operation');
    return res.json({ result: resultText, remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
  } catch (err: any) {
    console.error('Error in /api/gemini/refine:', String(err?.message || 'unknown error').slice(0, 500));
    const statusCode = Number(err?.statusCode || err?.status);
    const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500;
    if (!res.headersSent) return res.status(status).json({ error: err.message || 'فشل تدقيق المسودة.' });
    if (!res.writableEnded) {
      res.write(JSON.stringify({ type: 'error', error: err.message || 'فشل تدقيق المسودة.' }) + '\n');
      return res.end();
    }
  }
}
