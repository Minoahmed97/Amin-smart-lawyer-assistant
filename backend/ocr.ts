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

function mergeOverlappingHandwritingStripText(stripTexts: string[]): string {
  const mergedLines: string[] = [];
  for (const stripText of stripTexts) {
    let lines = String(stripText || '').replace(/\r/g, '').split('\n');
    const previousIndexed = mergedLines
      .map((line, index) => ({ line, index, key: line.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '') }))
      .filter((entry) => entry.key)
      .slice(-8);
    const nextIndexed = lines
      .map((line, index) => ({ line, index, key: line.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '') }))
      .filter((entry) => entry.key)
      .slice(0, 8);
    let overlap = 0;
    const maximum = Math.min(previousIndexed.length, nextIndexed.length);
    for (let count = maximum; count > 0; count--) {
      const previousTail = previousIndexed.slice(-count);
      const nextHead = nextIndexed.slice(0, count);
      if (previousTail.every((entry, index) => entry.key === nextHead[index].key)) {
        overlap = count;
        break;
      }
    }
    if (overlap > 0) lines = lines.slice(nextIndexed[overlap - 1].index + 1);
    mergedLines.push(...lines);
  }
  return mergedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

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

    const handwritingRequested = String(body?.handwritingMode || '') === '1';
    const isHandwritingOcr =
      handwritingRequested &&
      batchImages.length >= 2 &&
      batchImages.length <= 3 &&
      /\\.(jpe?g|png|webp|bmp)$/i.test(lowerName) &&
      batchImages.every((image) => String(image.mimeType || '').toLowerCase().startsWith('image/'));

    // Never silently reinterpret a selected handwritten upload as printed OCR.
    if (handwritingRequested && !isHandwritingOcr) {
      return res.status(400).json({
        error: 'تعذر تأكيد وضع الخط اليدوي: لم تصل شرائح الصورة اليدوية بالشكل المتوقع. أعد رفع الصورة مع اختيار «خط يدوي».',
      });
    }
    console.info('[OCR request] image mode confirmed', {
      jobId: String(body?._jobId || ''),
      handwritingRequested,
      handwritingMode: isHandwritingOcr,
      batchImageCount: batchImages.length,
      mimeType: lowerMime,
    });
    const ocrPrompt = isHandwritingOcr
      ? 'استخرج النص العربي المكتوب بخط اليد من الشريحة المعروضة فقط. اقرأ الأسطر من اليمين إلى اليسار، وحافظ على ترتيبها والأسماء والأرقام والتواريخ كما تظهر. ميّز الحروف المتشابهة اعتماداً على شكلها ونقاطها واتصالها الظاهر فقط. لا تصحح اللغة أو الصياغة القانونية، ولا تلخص ولا تضف عنواناً أو ترقيم صفحات أو شرحاً. أخرج النص الخام فقط. ضع [كلمة غير واضحة] مكان الكلمة التي لا يمكن قراءتها بصرياً، ولا تخمّنها.'
      : `استخرج النص من المستند القضائي (${fileName || 'المستند'}) بأعلى أمانة ممكنة للمصدر. هذه مهمة استخراج حرفي وليست مهمة تلخيص أو تحليل قانوني. قواعد الاستخراج الإلزامية: - حافظ على ترتيب الصفحات والفقرات والأسطر والجداول والعناوين قدر الإمكان. - حافظ على الأسماء والأرقام والتواريخ وعلامات الترقيم كما تظهر في الأصل، ولا تطبع الأرقام أو تغيّر صيغتها. - تعليمات خاصة بالخط اليدوي: افحص شكل الحروف واتصالها والنقاط والمسافات والكلمات المحيطة، خصوصاً في محاضر الشرطة المصرية وتحقيقات النيابة. استخدم سياق الجملة القانونية وموضوع المحضر لترجيح قراءة بين احتمالات تدعمها العلامات المرئية في الصورة فقط؛ لا تستكمل عبارة متوقعة لمجرد شيوعها، ولا تجعل السياق بديلاً عن الحروف غير الظاهرة. - لا تصحح الإملاء أو النحو، ولا تعِد الصياغة، ولا تستبدل التعبير الأصلي بصياغة قانونية مألوفة. - إذا بقيت كلمة غير مؤكدة بعد فحص الصورة والسياق، فاكتب حرفياً [كلمة غير واضحة] مكانها، ولا تخمّنها ولا تخترع أي كلمة. حافظ على الكلمات المقروءة قبلها وبعدها ولا تستبدل الجملة كلها بعلامة واحدة إذا كانت بعض كلماتها واضحة. - لا تضف وقائع أو أسماء أو أرقاماً أو تواريخ أو مواد قانونية أو أحكاماً غير ظاهرة في المستند. - إذا وجدت توقيعاً أو ختماً لا يمكن قراءة محتواه، فاذكر وجوده بإيجاز من دون نسبة اسم أو مضمون إليه. - أخرج النص المستخرج فقط دون مقدمة أو تعليق أو تحليل، ولا تدّعِ دقة مطلقة.`;;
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

      const orderedImages = batchImages.sort((a, b) => a.pageNumber - b.pageNumber);
      for (let imageIndex = 0; imageIndex < orderedImages.length; imageIndex++) {
        const image = orderedImages[imageIndex];
        if (completedImagePages.has(image.pageNumber)) continue;
        const pageText = batchPageTexts.find((page) => page.pageNumber === image.pageNumber)?.text || '';
        const pageTextContext = pageText
          ? '\n\nنص قابل للتحديد استخرجه PDF.js من الصفحة نفسها. حافظ عليه حرفياً، واستخدمه لمراجعة قراءة الصورة، وادمجه مع النص المستخرج دون تكرار:\n' + pageText
          : '';
        const pagePrompt = isHandwritingOcr
          ? ocrPrompt + '\n\nهذه الشريحة ' + image.pageNumber + ' من ' + orderedImages.length + ' شرائح أفقية متداخلة للصفحة نفسها. استخرج السطور الظاهرة في هذه الشريحة فقط كنص خام، دون وصف للصورة أو تقرير.'
          : ocrPrompt + '\n\nهذه صورة الصفحة رقم ' + image.pageNumber + ' من ملف PDF. استخرج نص هذه الصفحة وحدها كاملاً، ولا تنتقل إلى صفحة أخرى. لا تلخص ولا تسقط أي جزء مقروء.' + pageTextContext;
        const sliceStartedAt = Date.now();

        // A separate key/model rotation and deadline for every individual strip.
        if (isHandwritingOcr) {
          console.info('[Handwriting OCR] strip started', {
            jobId: String(body?._jobId || ''),
            strip: image.pageNumber,
            totalStrips: orderedImages.length,
            imageBytes: Math.floor(image.base64Data.length * 3 / 4),
          });
        }
        let pageTextResult = '';
        try {
          pageTextResult = await executeWithDedicatedOCRKeyRotation(async (ai, _key, model) => {
            const response = await ai.models.generateContent({
              skipAdaptiveAnswerLength: true,
              model,
              contents: [{ role: 'user', parts: [
                { text: pagePrompt },
                { inlineData: { mimeType: image.mimeType, data: image.base64Data } },
              ] }],
              config: { temperature: 0.2, maxOutputTokens: isHandwritingOcr ? 8192 : 32768 },
            } as any);
            const text = response.text?.trim() || '';
            if (!text) throw Object.assign(new Error('لم يُرجع النموذج ' + model + ' نصاً صالحاً للصفحة ' + image.pageNumber + ' من PDF.'), { status: 503, statusCode: 503 });
            return text;
          }, GEMINI_MODELS, isHandwritingOcr ? 65000 : 240000, isHandwritingOcr
            ? { advanceKeyOnTimeoutOr429: true, backoffBaseMs: 350, maxAttemptMs: 7500, maxAttemptsPerPair: 1, roundRobinKeys: true }
            : {});
        } catch (stripError: any) {
          if (isHandwritingOcr) {
            console.warn('[Handwriting OCR] strip failed', {
              jobId: String(body?._jobId || ''),
              strip: image.pageNumber,
              totalStrips: orderedImages.length,
              durationMs: Date.now() - sliceStartedAt,
              status: Number(stripError?.status || stripError?.statusCode || 0),
              reason: String(stripError?.message || stripError).slice(0, 240),
            });
          }
          throw stripError;
        }

        if (isHandwritingOcr) {
          console.info('[Handwriting OCR] strip completed', {
            jobId: String(body?._jobId || ''),
            strip: image.pageNumber,
            totalStrips: orderedImages.length,
            durationMs: Date.now() - sliceStartedAt,
            outputCharacters: pageTextResult.length,
          });
        }

        const mergedPageText = pageText && !pageTextResult.includes(pageText)
          ? pageTextResult + '\n\n[النص القابل للتحديد من الصفحة]\n' + pageText
          : pageTextResult;
        pageResults.set(image.pageNumber, mergedPageText);

        // Persist a page checkpoint immediately; a later timeout will resume
        // from the next unfinished page instead of OCR'ing successful pages again.
        if (body?.stream === true && typeof res.write === 'function') {
          res.write('data: ' + JSON.stringify({ type: 'chunk', text: '\n[[OCR_PAGE:' + image.pageNumber + ']]\n' + mergedPageText }) + '\n\n');
        }
        if (isHandwritingOcr && imageIndex < orderedImages.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 450));
        }
      }

      const orderedPageResults = [...pageResults.entries()].sort((a, b) => a[0] - b[0]);
      extractedText = isHandwritingOcr
        ? mergeOverlappingHandwritingStripText(orderedPageResults.map(([, text]) => text))
        : orderedPageResults.map(([pageNumber, text]) => '[الصفحة رقم ' + pageNumber + ']\n' + text).join('\n\n');
    } else {
      extractedText = await executeWithDedicatedOCRKeyRotation(async (ai, _key, model) => {
        const response = await ai.models.generateContent({
          skipAdaptiveAnswerLength: true,
          model,
          contents: [{ role: 'user', parts: [
            { text: ocrPrompt },
            { inlineData: { mimeType: safeGeminiMime, data: compactBase64 } },
          ] }],
          config: { temperature: 0.2, maxOutputTokens: 32768 },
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
