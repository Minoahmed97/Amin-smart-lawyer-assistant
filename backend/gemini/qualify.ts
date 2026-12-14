import { generateDeepLegalResponse } from './counter-brief.ts';
import { prepareLegalIntelligenceReport } from './legal-intelligence.ts';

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
    const { disputeDetails, clientGoals } = body || {};

    if (!disputeDetails || !disputeDetails.trim()) {
      return res.status(400).json({ error: 'يرجى تقديم تفاصيل النزاع.' });
    }

    rateLimit(req, 'gemini-qualify', 8, 10 * 60 * 1000);
    await enforceAiCooldown(req);

    limitBodyString(disputeDetails, 150000, 'تفاصيل النزاع');
    limitBodyString(clientGoals, 10000, 'الهدف');

    const legalIntelligenceReport = await prepareLegalIntelligenceReport('دراسة الموقف القانوني والبدائل قبل التقاضي', [
      { label: 'تفاصيل النزاع', text: disputeDetails },
      ...(typeof clientGoals === 'string' && clientGoals.trim() ? [{ label: 'هدف المحامي', text: clientGoals }] : []),
    ]);

    const prompt = '[مهمة دراسة الموقف القانوني والبدائل قبل التقاضي — وفق القانون المصري]: هذه المهمة ليست إعادة للتفنيد أو تقريراً لتكييف الدعوى وتحديد نوع الصحيفة؛ التفنيد هو المسؤول عن تحليل المستندات وتحديد المستند القضائي. ابدأ بخلاصة عملية تجيب عن سؤال المحامي: هل الموقف صالح لاتخاذ إجراء الآن، أم يلزم استكمال دليل أو اتخاذ خطوة سابقة؟ افحص الوقائع الثابتة والادعاءات والبيانات الناقصة، ومراكز الأطراف ومصادر الالتزام والمواعيد والإجراءات السابقة ذات الصلة. قيّم قوة الموقف ومواطن الضعف ومخاطر الإثبات والتقادم أو السقوط أو فوات المواعيد عند انطباقها، وحدد المستندات والأدلة الناقصة تحديداً عملياً. قارن البدائل السابقة على التقاضي بحسب ملاءمتها للوقائع: التفاوض أو التسوية أو الصلح، توجيه إنذار أو إعذار رسمي، تقديم تظلم أو شكوى أو طلب إداري، طلب إثبات حالة أو ندب خبير أو إجراء تحفظي، أو رفع الدعوى عند اكتمال شروطها. لكل بديل بيّن غرضه ومتطلباته ومخاطره وأثره الإجرائي المتوقع دون الجزم بما لا تسنده الأوراق. اذكر متى يكون التقاضي هو المسار الأنسب وما الذي يجب استيفاؤه قبله. لا تنشئ صحيفة أو مذكرة أو تقرير تفنيد، ولا تعِد تحديد نوع المستند القضائي؛ يمكن للمحامي نقل الوقائع والدراسة لاحقاً إلى الصياغة واختيار نوع المستند بنفسه. لا تستخدم خزنة المحامي أو نماذجها. لا تختلق واقعة أو مادة قانونية أو حكماً أو رقم طعن؛ وإذا تعذر التيقن من مرجع فاذكر أنه يحتاج إلى تحقق. ============================================================ تقرير دراسة الموقف من كامل تفاصيل النزاع والهدف: ' + legalIntelligenceReport + ' ============================================================ أخرج توصية مهنية موجزة للمحامي بين [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]] ثم الدراسة الكاملة بين [[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]. لا تعرض سلسلة التفكير الداخلية ولا تكرر العلامات داخل النص.';

    if (body?.stream === true) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      // Keep the Vercel stream alive while Gemini prepares its first token.
      // Without this, a slow first token can surface in the browser as
      // "Failed to fetch" even though the backend is still working.
      res.write(`data: ${JSON.stringify({ type: 'start' })}\n\n`);
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({ type: 'keepalive' })}\n\n`);
        }
      }, 5000);

      let streamedAny = false;
      const writeChunk = (text: string) => {
        if (text) {
          streamedAny = true;
          res.write(`data: ${JSON.stringify({ type: 'chunk', text })}\n\n`);
        }
      };
      try {
        // Forward actual model chunks as they arrive. The generator keeps
        // handling continuation internally while the client sees live output.
        await generateDeepLegalResponse(prompt, writeChunk, { resumeText: typeof body?._resumePartialText === 'string' ? body._resumePartialText : '' });
        if (!streamedAny) throw new Error('لم تُنتج خدمة الذكاء الاصطناعي نتيجة صالحة.');
        await consumeOperation(req, 'gemini-operation');
        res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
        return res.end();
      } catch (streamErr: any) {
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({ type: 'error', error: streamErr?.message || 'فشلت الاستجابة المتدفقة.' })}\n\n`);
          return res.end();
        }
        return;
      } finally {
        clearInterval(heartbeat);
      }
    }

    const resultText = await generateDeepLegalResponse(prompt);
    if (!resultText.trim()) throw new Error('لم تُنتج خدمة الذكاء الاصطناعي نتيجة صالحة.');
    const usage = await consumeOperation(req, 'gemini-operation');
    return res.json({ result: resultText, remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
  } catch (err: any) {
    console.error('Error in /api/gemini/qualify:', String(err?.message || 'unknown error').slice(0, 500));
    const statusCode = Number(err?.statusCode || err?.status);
    const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500;
    if (!res.headersSent) return res.status(status).json({ error: err.message || 'فشلت دراسة الموقف القانوني والبدائل.' });
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: 'error', error: err.message || 'فشلت دراسة الموقف القانوني والبدائل.' })}\n\n`);
      return res.end();
    }
  }
}
