import { generateDeepLegalResponse } from './counter-brief.ts';
import { prepareLegalIntelligenceReport } from './legal-intelligence.ts';
import { executeWithKeyRotation } from '../keyRotation.ts';
import { enforceAiCooldown, consumeOperation } from '../auth.ts';
import { rateLimit, limitBodyString } from '../security.ts';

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

    if (body && typeof body.messages === 'string') {
      try {
        body.messages = JSON.parse(body.messages);
      } catch {
        body.messages = null;
      }
    }

    const { taskType, originalContext, result, messages } = body || {};

    if (!['deconstruct', 'qualify', 'draft'].includes(taskType)) {
      return res.status(400).json({
        error: 'نوع المهمة غير صالح للدردشة القانونية.'
      });
    }

    if (typeof result !== 'string' || !result.trim()) {
      return res.status(400).json({
        error: 'لا توجد نتيجة أصلية لمناقشتها.'
      });
    }

    if (!Array.isArray(messages) || !messages.length) {
      return res.status(400).json({
        error: 'سجل المحادثة غير صالح.'
      });
    }

    limitBodyString(originalContext, 100000, 'سياق القضية');
    limitBodyString(result, 120000, 'النتيجة الأصلية');

    const contextMessages = messages.slice(-9);
    let conversationCharacters = 0;
    for (let index = 0; index < contextMessages.length; index += 1) {
      const message = contextMessages[index];
      if (!message || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string') {
        return res.status(400).json({ error: 'تتضمن المحادثة رسالة غير صالحة.' });
      }
      limitBodyString(message.content, index === contextMessages.length - 1 ? 10000 : 4000, 'رسالة المحادثة');
      conversationCharacters += message.content.length;
    }
    if (conversationCharacters > 35000) {
      const error: any = new Error('سجل المحادثة أطول من الحد الآمن للمتابعة. اختصر الرسائل السابقة ثم أعد المحاولة.');
      error.statusCode = 413;
      throw error;
    }
    const lastMessage = contextMessages[contextMessages.length - 1];
    if (!lastMessage || lastMessage.role !== 'user') {
      return res.status(400).json({ error: 'يجب أن تنتهي المحادثة بسؤال من المستخدم.' });
    }

    limitBodyString(lastMessage.content, 10000, 'رسالة المحادثة');

    rateLimit(req, 'gemini-legal-chat', 20, 10 * 60 * 1000);
    await enforceAiCooldown(req);

    const taskLabel =
      taskType === 'deconstruct'
        ? 'تفنيد والرد على مستند'
        : taskType === 'qualify'
        ? 'تكييف قانوني للنزاع'
        : 'صياغة قانونية';

    const latestUserMessage = lastMessage.content.trim();

    // اكتشاف طلب تعديل النتيجة
    const normalizedMessage = latestUserMessage
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .trim();

    const isDocumentEditIntent =
      /^(?:(?:من فضلك|لو سمحت|عايزك|عايز|عاوز|ممكن|ياريت)\s+)*(?:عدل|عدلي|تعديل|تعديلات|تعدل|تعدلي|اعدل|أعدل|غير|غيرلي|تغير|تغيير|بدل|بدلي|تبدل|احذف|تحذف|امسح|تمسح|شيل|تشيل|اضف|أضف|إضافة|ضيف|تضيف|زود|تزود|استبدل|استبدال|صحح|تصحح)(?=\s|$|[،,.!?؟:؛])/i.test(normalizedMessage) &&
      !/(?:اشرح|وضح|اعرض|وريني|اكتبلي في الشات|هاتلي في الشات)/i.test(normalizedMessage);

    let answer = '';
    let updatedResult: string | null = null;

    if (isDocumentEditIntent) {

      /*
       * Section-aware editing:
       * allow one or more complete sections to be revised while preserving
       * every part of the document outside the exact section replacements.
       */
      const editPrompt = `أنت محرر مستندات قانونية مصرية تعمل بناءً على تعليمات المحامي.
[طلب المحامي]
${latestUserMessage}

[المستند الحالي]
${result}

المطلوب:
1. افهم هل المحامي يطلب تعديل جملة، فقرة، قسم كامل (مثل الوقائع أو الدفاع أو الطلبات)، أم أكثر من قسم.
2. لا تشترط أن يحدد المحامي جملة حرفية. إذا سمّى قسمًا أو وصفه بوضوح، فتعامل مع القسم كاملًا كوحدة تعديل.
3. عند طلب تعديل قسم كامل: اجعل oldText هو النص الكامل الموجود حاليًا لذلك القسم، من عنوانه إن وجد وحتى بداية القسم التالي، مطابقًا حرفيًا للمستند. واجعل newText هو القسم بعد تنفيذ تعليمات المحامي.
4. عند طلب تعديل أكثر من قسم: أخرج عملية مستقلة لكل قسم، مع الحفاظ على ترتيب الأقسام ومحتواها القانوني غير المطلوب تغييره.
5. إذا طلب المحامي الإحالة إلى صحيفة الدعوى بدل إعادة سرد الوقائع، فنفذ ذلك في قسم الوقائع بصياغة إحالة قانونية مناسبة، ولا تطلب منه تحديد جملة بعينها.
6. لا تغيّر أي قسم لم يطلب المحامي تعديله. لا تعِد كتابة المستند كاملًا.
7. حافظ على الوقائع والأسماء والتواريخ والطلبات والدفوع والأسانيد كما هي ما لم يطلب المحامي تعديلها صراحة.
8. لا تختلق وقائع أو مستندات أو مواد قانونية أو أحكامًا.
9. إذا كان القسم المطلوب غير موجود أو تعذر تمييز حدوده بدقة، أرجع status بقيمة unclear واشرح السبب في reason بالعربية.
10. أخرج JSON صالحًا فقط، دون Markdown أو شرح خارجه، بهذا الشكل:
{
  "status": "ok",
  "edits": [
    {
      "section": "اسم القسم",
      "oldText": "النص الكامل المطابق حرفيًا للقسم قبل التعديل",
      "newText": "النص الكامل للقسم بعد التعديل"
    }
  ],
  "reason": ""
}
وفي حالة تعذر التنفيذ:
{
  "status": "unclear",
  "edits": [],
  "reason": "سبب محدد ومفهوم"
}
يجب أن تحتوي edits على عملية واحدة أو أكثر. ممنوع استخدام علامات الحذف بدل النص الكامل. `;

      const editResponse = await executeWithKeyRotation(
        async (ai, key, model) => {
          const response = await ai.models.generateContent({
            model,
            contents: editPrompt,
            config: {
              temperature: 0.1,
              maxOutputTokens: 16384,
              responseMimeType: 'application/json'
            }
          });

          const text = typeof response.text === 'string'
            ? response.text.trim()
            : '';

          if (!text) throw new Error('لم يصل رد صالح لتنفيذ التعديل.');
          return text;
        }
      );

      let editData: any;
      try {
        const cleanJson = String(editResponse)
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, '')
          .trim();
        editData = JSON.parse(cleanJson);
      } catch {
        throw new Error('تعذر قراءة خطة التعديل. حاول إعادة صياغة التعليمات.');
      }

      if (!editData || editData.status !== 'ok' || !Array.isArray(editData.edits) || !editData.edits.length) {
        return res.status(422).json({
          error: editData?.reason || 'لم أتمكن من تحديد القسم المطلوب تعديله داخل المستند.',
          updatedResult: null
        });
      }

      const edits = editData.edits.map((edit: any) => ({
        section: typeof edit?.section === 'string' ? edit.section : '',
        oldText: typeof edit?.oldText === 'string' ? edit.oldText : '',
        newText: typeof edit?.newText === 'string' ? edit.newText : ''
      }));

      if (edits.some((edit: any) => !edit.oldText.trim() || !edit.newText.trim())) {
        return res.status(422).json({
          error: 'خطة التعديل غير مكتملة؛ لم يصل النص الكامل للقسم القديم والجديد.',
          updatedResult: null
        });
      }

      // Validate every exact source section before changing anything.
      const locatedEdits = edits.map((edit: any) => {
        const firstIndex = result.indexOf(edit.oldText);
        if (firstIndex < 0) return { ...edit, firstIndex, invalid: 'missing' };
        if (result.indexOf(edit.oldText, firstIndex + edit.oldText.length) >= 0) {
          return { ...edit, firstIndex, invalid: 'duplicate' };
        }
        return { ...edit, firstIndex, lastIndex: firstIndex + edit.oldText.length };
      });

      const invalidEdit = locatedEdits.find((edit: any) => edit.invalid);
      if (invalidEdit) {
        return res.status(422).json({
          error: invalidEdit.invalid === 'duplicate'
            ? `تعذر تحديد قسم «${invalidEdit.section || 'المطلوب'}» لأنه يتكرر بالنص نفسه داخل المستند.`
            : `تعذر العثور على النص الكامل لقسم «${invalidEdit.section || 'المطلوب'}» مطابقًا للمستند الحالي. لم يتم تطبيق أي تعديل.`,
          updatedResult: null
        });
      }

      const orderedEdits = [...locatedEdits].sort((a: any, b: any) => a.firstIndex - b.firstIndex);
      for (let i = 1; i < orderedEdits.length; i += 1) {
        if (orderedEdits[i].firstIndex < orderedEdits[i - 1].lastIndex) {
          return res.status(422).json({
            error: 'تداخلت الأقسام المحددة للتعديل. لم يتم تطبيق أي تعديل حفاظًا على المستند.',
            updatedResult: null
          });
        }
      }

      // Apply from end to start so earlier offsets remain valid.
      let modifiedDocument = result;
      for (const edit of [...orderedEdits].reverse()) {
        modifiedDocument =
          modifiedDocument.slice(0, edit.firstIndex) +
          edit.newText +
          modifiedDocument.slice(edit.lastIndex);
      }

      if (!modifiedDocument.trim()) throw new Error('لا يمكن استبدال المستند بنتيجة فارغة.');
      if (modifiedDocument === result) {
        answer = 'النص المطلوب موجود بالفعل ولا يحتاج إلى تعديل.';
        updatedResult = null;
      } else {
        updatedResult = modifiedDocument;
        answer = `تم تنفيذ التعديل المطلوب على ${edits.length === 1 ? 'القسم المحدد' : `الأقسام المحددة (${edits.length})`}، مع الحفاظ على بقية المستند دون تغيير.`;
      }

    } else {

      /* * المحادثة القانونية العادية: * الحفاظ على نفس الوظيفة السابقة. */

      const legalChatContext = await prepareLegalIntelligenceReport(
        `متابعة الشات القانوني لمهمة ${taskLabel}؛ حافظ على سياق المحادثة والنتيجة الحالية وأي معلومات من القضية`, 
        [
          ...(typeof originalContext === 'string' && originalContext.trim() ? [{ label: 'السياق الأصلي للقضية', text: originalContext }] : []),
          { label: 'النتيجة الحالية للمستند', text: result },
          { label: 'سجل رسائل المحادثة السابقة', text: contextMessages.slice(0, -1).map((message: any) => `${message.role}: ${message.content}`).join('\n\n') },
        ],
      );
      const prompt = `أنت أمين، مساعد قانوني مصري شاطر وتفهم العامية المصرية بطلاقة. هذه متابعة لمهمة (${taskLabel}). أجب على طلب أو سؤال المحامي التالي في الشات مباشرة. إذا طلب عرض المذكرة أو جزء منها في الشات، اعرض المطلوب في الشات. لا تقم بتعديل المستند الأساسي. [تقرير العقل القانوني المنظم للسياق والنتيجة والمحادثة السابقة — مرجع شامل للمهمة الحالية]\n${legalChatContext}\n[طلب أو سؤال المحامي الحالي]\n${latestUserMessage}`;

      const rawAnswer = await generateDeepLegalResponse(prompt);

      answer = rawAnswer
        .replace(/^```(?:text|markdown|json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();

      updatedResult = null;
    }

    // الحفاظ على نظام احتساب العمليات الحالي
    const usage = await consumeOperation(req, 'gemini-operation');

    return res.status(200).json({
      result: answer,
      updatedResult,
      remainingCredits: usage.remainingCredits,
      trialRemaining: usage.trialRemaining
    });

  } catch (err: any) {

    console.error(
      'Error in /api/gemini/chat:',
      err?.message || 'unknown error'
    );

    const isTimeout = err?.message === 'AI_TIMEOUT';

    const statusCode = Number(err?.statusCode || err?.status);

    const status =
      isTimeout ? 504 :
      Number.isInteger(statusCode) &&
      statusCode >= 400 &&
      statusCode < 600
        ? statusCode
        : 500;

    return res.status(status).json({
      error: isTimeout
        ? 'استغرق الطلب وقتاً أطول من المعتاد. حاول مرة أخرى.'
        : (err?.message || 'تعذر إتمام الطلب. حاول مرة أخرى بعد قليل.')
    });

  }
}
