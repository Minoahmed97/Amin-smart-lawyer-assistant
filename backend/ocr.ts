import mammoth from 'mammoth';
import { executeWithDedicatedOCRKeyRotation, checkDedicatedOCRGeminiReadiness, GEMINI_MODELS } from './keyRotation.ts';

import { requireActiveSession, consumeOperation } from './auth.ts';
import { validateBase64Payload, limitBodyString } from './security.ts';
export const config = {
  api: {
    bodyParser: {
      sizeLimit: '50mb',
    },
  },
};

export default async function handler(req: any, res: any) {
  if (req.method === 'GET') {
    try {
      await requireActiveSession(req);
      const readiness = await checkDedicatedOCRGeminiReadiness(9000);
      return res.status(readiness.ready ? 200 : 503).json(readiness);
    } catch (err: any) {
      const statusCode = Number(err?.statusCode || err?.status);
      const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500;
      return res.status(status).json({ ready: false, keyCount: 0, checkedKeys: 0, error: err?.message || 'تعذر فحص جاهزية مجموعة OCR.' });
    }
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }


  try {
    await requireActiveSession(req);
    let body = req.body;
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {}
    }
    const { base64Data, mimeType, fileName, images: rawImages, pageTexts: rawPageTexts } = body || {};
    let compactBase64 = '';
    let batchImages: Array<{ pageNumber: number; mimeType: string; base64Data: string }> = [];
    let batchPageTexts: Array<{ pageNumber: number; text: string }> = [];
    if (typeof rawImages === 'string' && rawImages) {
      try { batchImages = JSON.parse(rawImages); } catch { return res.status(400).json({ error: 'بيانات صور صفحات PDF غير صالحة.' }); }
      limitBodyString(typeof rawPageTexts === 'string' ? rawPageTexts : '[]', 2 * 1024 * 1024, 'النصوص القابلة للتحديد في PDF');
      try { batchPageTexts = typeof rawPageTexts === 'string' ? JSON.parse(rawPageTexts) : []; } catch { return res.status(400).json({ error: 'النصوص القابلة للتحديد في PDF غير صالحة.' }); }
      if (!Array.isArray(batchImages) || !batchImages.length || batchImages.length > 100 || !Array.isArray(batchPageTexts)) {
        return res.status(400).json({ error: 'مجموعة صور PDF غير صالحة.' });
      }
      let totalBytes = 0;
      batchImages = batchImages.map((image: any) => {
        const pageNumber = Number(image?.pageNumber);
        const imageMime = String(image?.mimeType || '').toLowerCase();
        if (!Number.isInteger(pageNumber) || pageNumber < 1 || !['image/jpeg', 'image/png', 'image/webp', 'image/bmp'].includes(imageMime)) {
          throw Object.assign(new Error('بيانات إحدى صور صفحات PDF غير صالحة.'), { statusCode: 400 });
        }
        const data = validateBase64Payload(image?.base64Data, 20 * 1024 * 1024);
        const bytes = Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
        totalBytes += bytes;
        if (totalBytes > 20 * 1024 * 1024) throw Object.assign(new Error('حجم صور PDF بعد الضغط أكبر من الحد المسموح.'), { statusCode: 413 });
        return { pageNumber, mimeType: imageMime, base64Data: data };
      }).sort((a: any, b: any) => a.pageNumber - b.pageNumber);
      batchPageTexts = batchPageTexts.map((page: any) => {
        if (!Number.isInteger(Number(page?.pageNumber)) || Number(page.pageNumber) < 1 || typeof page?.text !== 'string') {
          throw Object.assign(new Error('بيانات صفحة نصية داخل PDF غير صالحة.'), { statusCode: 400 });
        }
        limitBodyString(page.text, 100000, 'نص صفحة PDF');
        return { pageNumber: Number(page.pageNumber), text: page.text };
      }).sort((a: any, b: any) => a.pageNumber - b.pageNumber);
    } else {
      compactBase64 = validateBase64Payload(base64Data, 20 * 1024 * 1024);
    }
    limitBodyString(fileName, 255, 'اسم الملف');
    const lowerMime = String(mimeType || '').toLowerCase();
    const lowerName = String(fileName || '').toLowerCase();
    const allowed = ['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','image/jpeg','image/png','image/webp','image/bmp'];
    const allowedExt = /\.(pdf|doc|docx|jpe?g|png|webp|bmp)$/i.test(lowerName);
    if (!allowedExt || (lowerMime && !allowed.includes(lowerMime))) {
      return res.status(400).json({ error: 'نوع الملف غير مدعوم.' });
    }


    const isWord =
      (mimeType && (mimeType.includes('wordprocessingml') || mimeType.includes('msword'))) ||
      lowerName.endsWith('.docx') ||
      lowerName.endsWith('.doc');

    // 1. If Word document
    if (isWord) {
      const fileBuffer = Buffer.from(compactBase64, 'base64');
      try {
        const mammothResult = await mammoth.extractRawText({ buffer: fileBuffer });
        if (mammothResult.value && mammothResult.value.trim().length > 0) {
          const usage = await consumeOperation(req, 'ocr');
          return res.json({ text: mammothResult.value.trim(), remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
        }
      } catch (wordErr) {
        console.warn('Word extraction fallback:', wordErr);
      }

      try {
        const utf8Text = fileBuffer.toString('utf8');
        const utf16Text = fileBuffer.toString('utf16le');
        const combined = `${utf8Text}\n${utf16Text}`;
        const arabicAndTextChunks = combined.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FFa-zA-Z0-9\s.,;:!?()-]{4,}/g);
        if (arabicAndTextChunks && arabicAndTextChunks.length > 0) {
          const clean = arabicAndTextChunks
            .join(' ')
            .replace(/\s+/g, ' ')
            .replace(/<[^>]+>/g, '')
            .trim();
          if (clean.length > 30) {
            const usage = await consumeOperation(req, 'ocr');
            return res.json({ text: clean, remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
          }
        }
      } catch {}
      throw new Error(`تعذر استخراج نص ملف وورد (${fileName || 'المحدد'}).`);
    }

    // 2. الصور وملفات PDF تمر حصرياً عبر تدوير مفاتيح ونماذج Gemini المخصصة لـ OCR.
    // The client compresses images to JPEG even when the original filename is
    // .png or .webp, so prefer the MIME type describing the uploaded bytes.
    let safeGeminiMime = 'image/jpeg';
    if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
      safeGeminiMime = 'application/pdf';
    } else if (lowerMime === 'image/png') {
      safeGeminiMime = 'image/png';
    } else if (lowerMime === 'image/webp') {
      safeGeminiMime = 'image/webp';
    } else if (lowerMime === 'image/bmp') {
      safeGeminiMime = 'image/bmp';
    }

    const isHandwritingOcr = String(body?.handwritingMode || '') === '1' && safeGeminiMime.startsWith('image/');
    const ocrPrompt = isHandwritingOcr
      ? 'استخرج النص العربي المكتوب بخط اليد من الصورة حرفياً. افحص كل سطر من اليمين إلى اليسار، وميّز الحروف المتشابهة واتصالها والنقاط والهمزات والتاء المربوطة والهاء والياء والأرقام. استخدم سياق الجملة فقط لترجيح قراءة تؤيدها العلامات الظاهرة، ولا تخمّن كلمة أو تستكمل عبارة. حافظ على الأسماء والأرقام والتواريخ وترتيب الأسطر كما في الصورة، ولا تصحح الإملاء أو تعِد الصياغة. إذا تعذرت قراءة كلمة فاكتب [كلمة غير واضحة] في موضعها فقط، مع إبقاء بقية النص المقروء. أخرج النص المستخرج فقط دون مقدمة أو تقرير.'
      : `استخرج النص من المستند القضائي (${fileName || 'المستند'}) بأعلى أمانة ممكنة للمصدر. هذه مهمة استخراج حرفي وليست مهمة تلخيص أو تحليل قانوني. قواعد الاستخراج الإلزامية: - حافظ على ترتيب الصفحات والفقرات والأسطر والجداول والعناوين قدر الإمكان. - حافظ على الأسماء والأرقام والتواريخ وعلامات الترقيم كما تظهر في الأصل، ولا تطبع الأرقام أو تغيّر صيغتها. - تعليمات خاصة بالخط اليدوي: افحص شكل الحروف واتصالها والنقاط والمسافات والكلمات المحيطة، خصوصاً في محاضر الشرطة المصرية وتحقيقات النيابة. استخدم سياق الجملة القانونية وموضوع المحضر لترجيح قراءة بين احتمالات تدعمها العلامات المرئية في الصورة فقط؛ لا تستكمل عبارة متوقعة لمجرد شيوعها، ولا تجعل السياق بديلاً عن الحروف غير الظاهرة. - لا تصحح الإملاء أو النحو، ولا تعِد الصياغة، ولا تستبدل التعبير الأصلي بصياغة قانونية مألوفة. - إذا بقيت كلمة غير مؤكدة بعد فحص الصورة والسياق، فاكتب حرفياً [كلمة غير واضحة] مكانها، ولا تخمّنها ولا تخترع أي كلمة. حافظ على الكلمات المقروءة قبلها وبعدها ولا تستبدل الجملة كلها بعلامة واحدة إذا كانت بعض كلماتها واضحة. - لا تضف وقائع أو أسماء أو أرقاماً أو تواريخ أو مواد قانونية أو أحكاماً غير ظاهرة في المستند. - إذا وجدت توقيعاً أو ختماً لا يمكن قراءة محتواه، فاذكر وجوده بإيجاز من دون نسبة اسم أو مضمون إليه. - أخرج النص المستخرج فقط دون مقدمة أو تعليق أو تحليل، ولا تدّعِ دقة مطلقة.`;
    let extractedText = '';
    if (batchImages.length) {
      // Keep a durable checkpoint per page. A retry skips pages already completed
      // and rotates Gemini keys/models only for the page that actually failed.
      const pageResults = new Map<number, string>();
      const completedImagePages = new Set<number>();
      for (const page of batchPageTexts) pageResults.set(page.pageNumber, page.text);
      const savedPagePattern = /\[\[OCR_PAGE:(\d+)\]\]\n([\s\S]*?)(?=\n\[\[OCR_PAGE:\d+\]\]\n|$)/g;
      const savedPartial = String(body?._resumePartialText || '');
      let savedMatch: RegExpExecArray | null;
      while ((savedMatch = savedPagePattern.exec(savedPartial)) !== null) {
        const savedPageNumber = Number(savedMatch[1]);
        const savedPageText = savedMatch[2].trim();
        if (Number.isInteger(savedPageNumber) && savedPageNumber > 0 && savedPageText) {
          pageResults.set(savedPageNumber, savedPageText);
          completedImagePages.add(savedPageNumber);
        }
      }

      for (const image of batchImages.sort((a, b) => a.pageNumber - b.pageNumber)) {
        if (completedImagePages.has(image.pageNumber)) continue;
        const pageText = batchPageTexts.find((page) => page.pageNumber === image.pageNumber)?.text || '';
        const pageTextContext = pageText
          ? '\n\nنص قابل للتحديد استخرجه PDF.js من الصفحة نفسها. حافظ عليه حرفياً، واستخدمه لمراجعة قراءة الصورة، وادمجه مع النص المستخرج دون تكرار:\n' + pageText
          : '';
        const pagePrompt = ocrPrompt + '\n\nهذه صورة الصفحة رقم ' + image.pageNumber + ' من ملف PDF. استخرج نص هذه الصفحة وحدها كاملاً، ولا تنتقل إلى صفحة أخرى. لا تلخص ولا تسقط أي جزء مقروء.' + pageTextContext;

        // A separate key/model rotation and deadline for every individual page.
        const pageTextResult = await executeWithDedicatedOCRKeyRotation(async (ai, _key, model) => {
          const response = await ai.models.generateContent({
            skipAdaptiveAnswerLength: true,
            model,
            contents: [{ role: 'user', parts: [
              { text: pagePrompt },
              { inlineData: { mimeType: image.mimeType, data: image.base64Data } },
            ] }],
            config: { temperature: 0.2, maxOutputTokens: 32768 },
          } as any);
          const text = response.text?.trim() || '';
          if (!text) throw Object.assign(new Error('لم يُرجع النموذج ' + model + ' نصاً صالحاً للصفحة ' + image.pageNumber + ' من PDF.'), { status: 503, statusCode: 503 });
          return text;
        }, GEMINI_MODELS, 240000);

        const mergedPageText = pageText && !pageTextResult.includes(pageText)
          ? pageTextResult + '\n\n[النص القابل للتحديد من الصفحة]\n' + pageText
          : pageTextResult;
        pageResults.set(image.pageNumber, mergedPageText);

        // Persist a page checkpoint immediately; a later timeout will resume
        // from the next unfinished page instead of OCR'ing successful pages again.
        if (body?.stream === true && typeof res.write === 'function') {
          res.write('data: ' + JSON.stringify({ type: 'chunk', text: '\n[[OCR_PAGE:' + image.pageNumber + ']]\n' + mergedPageText }) + '\n\n');
        }
      }

      extractedText = [...pageResults.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([pageNumber, text]) => '[الصفحة رقم ' + pageNumber + ']\n' + text)
        .join('\n\n');
    } else {
      extractedText = await executeWithDedicatedOCRKeyRotation(async (ai, _key, model) => {
        const response = await ai.models.generateContent({
          skipAdaptiveAnswerLength: true,
          model,
          contents: [{ role: 'user', parts: [
            { text: ocrPrompt },
            { inlineData: { mimeType: safeGeminiMime, data: compactBase64 } },
          ] }],
          config: { temperature: 0.2, maxOutputTokens: isHandwritingOcr ? 12288 : 32768 },
        } as any);
        const text = response.text?.trim() || '';
        if (!text) {
          throw Object.assign(new Error(`لم يُرجع النموذج ${model} نصاً مستخرجاً صالحاً.`), {
            status: 503,
            statusCode: 503,
          });
        }
        return text;
      }, GEMINI_MODELS, 240000);
    }

    if (extractedText) {
      const usage = await consumeOperation(req, 'ocr');
      return res.json({ text: extractedText, remainingCredits: usage.remainingCredits, trialRemaining: usage.trialRemaining });
    }
    throw new Error('فشل استخراج النص.');
  } catch (err: any) {
    console.error('OCR Error:', err);
    const statusCode = Number(err?.statusCode || err?.status);
    const status = Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500;
    return res.status(status).json({ error: err.message || 'حدث خطأ أثناء معالجة المستند.' });
  }
}
