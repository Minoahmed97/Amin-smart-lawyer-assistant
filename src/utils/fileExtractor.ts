import mammoth from 'mammoth';
import { getSessionToken } from '../services/authService.ts';
import { runSavedOcrTask, runSavedOcrBatchTask, type SavedOcrTaskLifecycle } from '../services/aiService.ts';
import { getActiveLawyerUserId } from './legalVaultService.ts';

export interface ExtractTextOptions {
  userId?: string;
  jobId?: string;
  signal?: AbortSignal;
  onStage?: (stage: 'preparing' | 'processing') => void | Promise<void>;
  onPageProgress?: (progress: { completedPages: number; totalPages: number; percentage: number; renderedImagePages: number }) => void | Promise<void>;
  onJobStatus?: SavedOcrTaskLifecycle['onStatus'];
  enqueueOnly?: boolean;
  deferQueue?: boolean;
  handwritingMode?: boolean;
  onOcrProgress?: (partialText: string) => void | Promise<void>;
}

export interface ExtractedFileResult {
  fileName: string;
  fileType: string;
  text: string;
  previewSnippet: string;
  characterCount: number;
  backgroundJobId?: string;
  handwritingStripCount?: number;
}

export function fileToBase64(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const base64 = result.includes(',') ? result.split(',')[1] : result;
      resolve(base64);
    };
    reader.onerror = (error) => reject(error);
    reader.readAsDataURL(file);
  });
}

/** * تجهيز الصور قبل OCR: تحويل إلى رمادي، تصغير الأبعاد، وضغط JPEG. * يحاول إبقاء ملف الصورة الناتج دون 1MB مع الحفاظ على وضوح النص قدر الإمكان. */
/**
 * Preserve the original image bytes for OCR. Do not downscale or re-encode:
 * handwriting, dots and fine pen strokes can disappear during lossy resizing.
 * The server accepts a 20 MB base64 payload, so keep the raw file below 14 MB.
 */
export async function compressAndResizeImage( file: File, maxDimension = 1800, quality = 0.82, ): Promise<{ base64Data: string; mimeType: string }> {
  const MAX_IMAGE_BYTES = 1024 * 1024;
  const encodeCanvas = (canvas: HTMLCanvasElement, q: number) =>
    new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', q));

  const loadImage = async (): Promise<{ source: CanvasImageSource; width: number; height: number; close?: () => void }> => {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    }
    const sourceUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('تعذر فتح الصورة للضغط.'));
        image.src = sourceUrl;
      });
      return { source: img, width: img.naturalWidth, height: img.naturalHeight };
    } finally {
      URL.revokeObjectURL(sourceUrl);
    }
  };

  if (typeof document === 'undefined') {
    const base64Data = await fileToBase64(file);
    return { base64Data, mimeType: resolveMimeType(file) };
  }

  try {
    const image = await loadImage();
    let maxSide = Math.max(1200, maxDimension);
    let resultBlob: Blob | null = null;
    try {
      // Preserve color and readable detail first; reduce dimensions only as a last resort.
      for (let dimensionPass = 0; dimensionPass < 4; dimensionPass++) {
        const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
        const width = Math.max(1, Math.round(image.width * scale));
        const height = Math.max(1, Math.round(image.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('تعذر تجهيز الصورة للضغط.');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(image.source, 0, 0, width, height);

        for (const q of [Math.max(0.86, quality), 0.82, 0.78, 0.74, 0.70, 0.66]) {
          const candidate = await encodeCanvas(canvas, q);
          if (candidate && (!resultBlob || candidate.size < resultBlob.size)) resultBlob = candidate;
          if (candidate && candidate.size <= MAX_IMAGE_BYTES) {
            resultBlob = candidate;
            break;
          }
        }
        if (resultBlob && resultBlob.size <= MAX_IMAGE_BYTES) break;
        if (maxSide <= 1200) break;
        maxSide = Math.max(1200, Math.floor(maxSide * 0.85));
      }
    } finally {
      image.close?.();
    }

    // The server accepts up to 20 MB of base64. Prefer a clear image over destructive
    // downscaling merely to satisfy the former 1 MB client-side target.
    if (!resultBlob || resultBlob.size > 14 * 1024 * 1024) {
      throw new Error('حجم الصورة أكبر من الحد الآمن للإرسال بعد محاولات الضغط مع الحفاظ على وضوحها.');
    }
    const base64Data = await fileToBase64(resultBlob);
    return { base64Data, mimeType: 'image/jpeg' };
  } catch (error) {
    console.warn('Image compression failed:', error);
    throw new Error(error instanceof Error ? error.message : 'تعذر تجهيز الصورة مع الحفاظ على وضوح الكتابة. جرّب صورة أوضح أو أصغر.');
  }
}

/**
 * Handwritten-image-only preparation. Printed images never use this helper.
 * Downscale, gently enhance grayscale, crop only obvious empty borders, then
 * divide the page into 2 or 3 horizontal strips with 10% overlap.
 */
async function prepareHandwrittenImageStrips(
  file: File,
): Promise<Array<{ pageNumber: number; base64Data: string; mimeType: string }>> {
  if (typeof document === 'undefined') throw new Error('تجهيز صور الخط اليدوي يتطلب فتح الصورة داخل المتصفح.');

  let source: CanvasImageSource;
  let sourceWidth = 0;
  let sourceHeight = 0;
  let closeSource: (() => void) | undefined;
  let sourceUrl = '';

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    source = bitmap;
    sourceWidth = bitmap.width;
    sourceHeight = bitmap.height;
    closeSource = () => bitmap.close();
  } else {
    sourceUrl = URL.createObjectURL(file);
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('تعذر فتح صورة الخط اليدوي.'));
      element.src = sourceUrl;
    });
    source = image;
    sourceWidth = image.naturalWidth;
    sourceHeight = image.naturalHeight;
  }

  try {
    if (!sourceWidth || !sourceHeight) throw new Error('أبعاد صورة الخط اليدوي غير صالحة.');
    const scale = Math.min(1, 1600 / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = width;
    baseCanvas.height = height;
    const context = baseCanvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('تعذر تجهيز صورة الخط اليدوي.');
    context.fillStyle = '#FFFFFF';
    context.fillRect(0, 0, width, height);
    context.drawImage(source, 0, 0, width, height);

    const imageData = context.getImageData(0, 0, width, height);
    const pixels = imageData.data;
    const rowInk = new Uint32Array(height);
    const columnInk = new Uint32Array(width);
    let inkPixels = 0;
    const borderX = Math.max(2, Math.round(width * 0.012));
    const borderY = Math.max(2, Math.round(height * 0.012));

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const gray = 0.299 * pixels[index] + 0.587 * pixels[index + 1] + 0.114 * pixels[index + 2];
        const enhanced = Math.max(0, Math.min(255, 190 + (gray - 190) * 1.16));
        pixels[index] = enhanced;
        pixels[index + 1] = enhanced;
        pixels[index + 2] = enhanced;

        // Ignore the outer camera frame while detecting the written content.
        if (x < borderX || x >= width - borderX || y < borderY || y >= height - borderY) continue;
        if (enhanced < 218 && enhanced > 12) {
          rowInk[y]++;
          columnInk[x]++;
          inkPixels++;
        }
      }
    }
    context.putImageData(imageData, 0, 0);

    const rowThreshold = Math.max(3, Math.round(width * 0.0012));
    const columnThreshold = Math.max(3, Math.round(height * 0.0012));
    let top = 0;
    while (top < height && rowInk[top] < rowThreshold) top++;
    let bottom = height - 1;
    while (bottom > top && rowInk[bottom] < rowThreshold) bottom--;
    let left = 0;
    while (left < width && columnInk[left] < columnThreshold) left++;
    let right = width - 1;
    while (right > left && columnInk[right] < columnThreshold) right--;

    const padX = Math.round(width * 0.02);
    const padY = Math.round(height * 0.02);
    const cropLeft = Math.max(0, left - padX);
    const cropTop = Math.max(0, top - padY);
    const cropRight = Math.min(width, right + padX + 1);
    const cropBottom = Math.min(height, bottom + padY + 1);
    const candidateWidth = cropRight - cropLeft;
    const candidateHeight = cropBottom - cropTop;
    const shouldCrop =
      candidateWidth >= width * 0.62 &&
      candidateHeight >= height * 0.62 &&
      (cropLeft > width * 0.035 || cropTop > height * 0.035 ||
       cropRight < width * 0.965 || cropBottom < height * 0.965);

    const contentCanvas = document.createElement('canvas');
    const contentWidth = shouldCrop ? candidateWidth : width;
    const contentHeight = shouldCrop ? candidateHeight : height;
    contentCanvas.width = contentWidth;
    contentCanvas.height = contentHeight;
    const contentContext = contentCanvas.getContext('2d');
    if (!contentContext) throw new Error('تعذر قص هوامش صورة الخط اليدوي.');
    contentContext.drawImage(
      baseCanvas,
      shouldCrop ? cropLeft : 0,
      shouldCrop ? cropTop : 0,
      contentWidth,
      contentHeight,
      0,
      0,
      contentWidth,
      contentHeight,
    );

    const inkRatio = inkPixels / Math.max(1, width * height);
    const activeRowRatio = rowInk.reduce((count, value) => count + (value >= rowThreshold ? 1 : 0), 0) / Math.max(1, height);
    const stripCount = (inkRatio >= 0.03 || activeRowRatio >= 0.15) ? 3 : 2;
    const overlap = 0.10;
    const stripHeight = Math.min(contentHeight, Math.ceil(contentHeight / (stripCount - (stripCount - 1) * overlap)));
    const step = Math.max(1, Math.floor(stripHeight * (1 - overlap)));
    const starts = Array.from({ length: stripCount }, (_, index) =>
      index === stripCount - 1 ? Math.max(0, contentHeight - stripHeight) : Math.min(index * step, Math.max(0, contentHeight - stripHeight)),
    );

    const strips: Array<{ pageNumber: number; base64Data: string; mimeType: string }> = [];
    let totalBytes = 0;
    for (let index = 0; index < starts.length; index++) {
      const stripCanvas = document.createElement('canvas');
      stripCanvas.width = contentWidth;
      stripCanvas.height = Math.min(stripHeight, contentHeight - starts[index]);
      const stripContext = stripCanvas.getContext('2d');
      if (!stripContext) throw new Error('تعذر تقسيم صورة الخط اليدوي إلى شرائح.');
      stripContext.drawImage(
        contentCanvas,
        0, starts[index], contentWidth, stripCanvas.height,
        0, 0, contentWidth, stripCanvas.height,
      );
      const blob = await new Promise<Blob>((resolve, reject) => {
        stripCanvas.toBlob(
          (value) => value ? resolve(value) : reject(new Error('تعذر ضغط إحدى شرائح الخط اليدوي.')),
          'image/jpeg',
          0.90,
        );
      });
      totalBytes += blob.size;
      if (blob.size > 14 * 1024 * 1024 || totalBytes > 18 * 1024 * 1024) {
        throw new Error('حجم شرائح الخط اليدوي أكبر من الحد الآمن للإرسال.');
      }
      strips.push({ pageNumber: index + 1, base64Data: await fileToBase64(blob), mimeType: 'image/jpeg' });
    }
    return strips;
  } finally {
    closeSource?.();
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  }
}

export function resolveMimeType(file: File): string {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.pdf')) return 'application/pdf';
  if (lowerName.endsWith('.png')) return 'image/png';
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg';
  if (lowerName.endsWith('.webp')) return 'image/webp';
  if (lowerName.endsWith('.bmp')) return 'image/bmp';
  if (lowerName.endsWith('.docx')) {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (lowerName.endsWith('.doc')) return 'application/msword';
  return file.type || 'image/jpeg';
}

/** * استخراج النصوص عبر خادم OCR الموجه من خلال خدمة التدوير الآلي لمفاتيح الذكاء الاصطناعي. */
async function extractTextViaServerOCROnce(base64Data: string, mimeType: string, fileName: string): Promise<string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const sessionToken = getSessionToken();
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;

  let response: Response;
  try {
    // يستغرق OCR وقتاً أطول من طلبات JSON العادية.
    // ترسل النقطة النهائية أحداث الحفاظ على الاتصال أثناء عمل Gemini لتعذير انقطاع الاتصال قبل استلام النص.
    response = await fetch('/api/ocr', {
      method: 'POST',
      headers,
      body: JSON.stringify({ base64Data, mimeType, fileName, stream: true }),
    });
  } catch (error: any) {
    if (error instanceof TypeError || /failed to fetch|network error/i.test(String(error?.message || ''))) {
      throw new Error('انقطع الاتصال بخادم استخراج النصوص قبل استلام النتيجة. تأكد من اتصال الإنترنت ومن نشر مسار البرمجة على الخادم، ثم أعد المحاولة.');
    }
    throw error;
  }

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(errorData?.error || `فشل الاستخراج (${response.status})`);
  }

  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    if (!response.body) throw new Error('أُغلق اتصال استخراج النصوص قبل استلام النتيجة.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalResult: any = null;
    let serverError = '';

    const processFrame = (frame: string) => {
      const data = frame
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('\n');
      if (!data) return;
      try {
        const event = JSON.parse(data);
        if (event?.type === 'done') finalResult = event;
        else if (event?.type === 'error') serverError = String(event.error || 'فشل استخراج النص من المستند.');
      } catch {
        // يتجاهل إطارات الحفاظ على الاتصال غير المكتملة أو غير المتعلقة؛
        // حيث يمرر محلل المخزن الإطارات الكاملة لهذه الدالة.
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });

        let separatorMatch: RegExpMatchArray | null;
        while ((separatorMatch = buffer.match(/\r?\n\r?\n/)) !== null) {
          const separatorIndex = separatorMatch.index ?? -1;
          if (separatorIndex < 0) break;
          processFrame(buffer.slice(0, separatorIndex));
          buffer = buffer.slice(separatorIndex + separatorMatch[0].length);
        }

        if (done) {
          if (buffer.trim()) processFrame(buffer);
          break;
        }
      }
    } catch (error: any) {
      if (error instanceof TypeError || /failed to fetch|network error/i.test(String(error?.message || ''))) {
        throw new Error('انقطع الاتصال أثناء استخراج النص. لم تصل النتيجة كاملة؛ تحقق من الاتصال ثم أعد المحاولة.');
      }
      throw error;
    } finally {
      reader.releaseLock();
    }

    if (serverError) throw new Error(serverError);
    if (typeof finalResult?.text === 'string' && finalResult.text.trim()) return finalResult.text.trim();
    throw new Error('انتهى اتصال استخراج النص دون إرجاع النص المستخرج. أعد المحاولة، وإذا تكرر الخطأ فراجع سجل واجهة البرمجة على الخادم.');
  }

  // قد ينتهي استخراج ملفات وورد محلياً في الخادم ويرجع JSON عادي.
  const data = await response.json().catch(() => ({}));
  if (data && typeof data.text === 'string' && data.text.trim()) return data.text.trim();
  throw new Error(data?.error || 'خدمة استخراج النص لم ترجع نصاً صالحاً.');
}


/** Check the server-managed OCR key/model pool before a batch of images/PDFs starts. */
export async function checkServerOCRReadiness(): Promise<void> {
  const headers: Record<string, string> = { 'Cache-Control': 'no-store' };
  const sessionToken = getSessionToken();
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  let response: Response;
  try {
    response = await fetch('/api/ocr', { method: 'GET', headers, cache: 'no-store' });
  } catch {
    throw new Error('تعذر فحص جاهزية مفاتيح الصور والمستندات بسبب انقطاع الاتصال بالخادم.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result?.ready !== true) {
    throw new Error(result?.message || result?.error || 'مجموعة مفاتيح الصور والمستندات (OCR) غير جاهزة. راجعها من لوحة إدارة المنصة.');
  }
}

/** * إعادة محاولة محدودة لاستخراج OCR عند تأكيد أن الخادم أعاد خطأ مؤقتاً من Gemini. * لا نعيد المحاولة عند انقطاع اتصال غامض، لتجنب تكرار عملية قد تكون نجحت واحتسبت بالفعل. */
export async function extractTextViaServerOCR(base64Data: string, mimeType: string, fileName: string): Promise<string> {
  try {
    return await extractTextViaServerOCROnce(base64Data, mimeType, fileName);
  } catch (error: any) {
    const message = String(error?.message || '');
    const isTransientProviderFailure =
      /\b(?:503|504)\b|DEADLINE_EXCEEDED|temporar(?:y|ily)|unavailable|high demand|مشغول.{0,20}مؤقت|انتهت المهلة المتاحة|تعذر الاتصال بنماذج|تعذر الاتصال بـ Gemini/i.test(message);
    const isConnectionInterruption =
      /انقطع الاتصال|أُغلق اتصال استخراج النصوص|انتهى اتصال استخراج النص|failed to fetch|network error|load failed/i.test(message);

    if (!isTransientProviderFailure && !isConnectionInterruption) throw error;

    // محاولة واحدة بعد انتظار قصير عند تعطل مؤقت من المزود أو انقطاع الاتصال.
    // لا نغيّر ضغط الصور أو طريقة استخراجها أو بقية وظائف التطبيق.
    await new Promise((resolve) => setTimeout(resolve, isConnectionInterruption ? 2000 : 1200));
    return await extractTextViaServerOCROnce(base64Data, mimeType, fileName);
  }
}

export async function extractTextFromDocx(file: File): Promise<string> {
  if (file.name.startsWith('~$')) {
    throw new Error(
      `هذا ملف مؤقت (${file.name}) تم إنشاؤه بواسطة مايكروسوفت وورد (~$). يرجى اختيار الملف الأصلي.`
    );
  }
  if (file.size === 0) {
    throw new Error('الملف فارغ.');
  }
  const arrayBuffer = await file.arrayBuffer();
  try {
    const result = await mammoth.extractRawText({ arrayBuffer });
    if (result.value && result.value.trim().length > 0) {
      return result.value.trim();
    }
    throw new Error('فشل استخراج محتوى وورد.');
  } catch (err: any) {
    console.warn('Mammoth extraction failed, will attempt server fallback:', err);
    throw err;
  }
}

export async function extractTextFromLegacyDoc(file: File): Promise<string> {
  if (file.name.startsWith('~$')) {
    throw new Error('ملف مؤقت (~$). اختر ملف وورد الأصلي.');
  }
  try {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const rawText = decoder.decode(bytes);
    const chunks = rawText.match(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\w\s.,;:!?()-]{4,}/g);
    if (chunks && chunks.length > 0) {
      const extracted = chunks.join('\n').replace(/\s{2,}/g, ' ').trim();
      if (extracted.length > 50) {
        return extracted;
      }
    }
  } catch (e) {
    console.warn('Legacy .doc parsing attempt failed:', e);
  }
  throw new Error(`تعذر استخراج نص وورد القديم (${file.name}).`);
}

/** * أداة الاستخراج الشاملة والسريعة: * 1. وورد (.docx): تستخرج مصلحة Mammoth النص فوراً في العميل. * 2. وورد (.doc): فك تشفير البيانات من العميل أو عبر خادم OCR. * 3. بي دي إف والصور: يقوم العميل بضغط الصورة واستخراجها عبر خادم OCR المركزي. * 4. الملفات النصية (.txt): قراءة فورية للنص. */
// OCR uploads are serialized per browser tab so each image gets a complete
// server-side key/model rotation before the next image starts.
let ocrUploadQueue: Promise<void> = Promise.resolve();
let lastOcrUploadFinishedAt = 0;
async function runQueuedOcrTask(
  base64Data: string,
  mimeType: string,
  fileName: string,
  recoveryScope: string,
  options: ExtractTextOptions = {},
): Promise<{ text: string; jobId: string }> {
  let releaseQueue!: () => void;
  const previous = ocrUploadQueue;
  ocrUploadQueue = new Promise<void>((resolve) => { releaseQueue = resolve; });
  await previous.catch(() => undefined);
  try {
    const minimumGapMs = 5000;
    const waitMs = Math.max(0, minimumGapMs - (Date.now() - lastOcrUploadFinishedAt));
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    if (options.signal?.aborted) throw new DOMException('تم إلغاء معالجة الملف.', 'AbortError');
    await options.onStage?.('processing');
    return await runSavedOcrTask(
      base64Data,
      mimeType,
      fileName,
      recoveryScope,
      options.userId || getActiveLawyerUserId(),
      options.jobId,
      { onStatus: options.onJobStatus, signal: options.signal, enqueueOnly: options.enqueueOnly, deferQueue: options.deferQueue, onProgress: options.onOcrProgress },
    );
  } finally {
    lastOcrUploadFinishedAt = Date.now();
    releaseQueue();
  }
}

async function runQueuedOcrBatchTask(
  images: Array<{ pageNumber: number; base64Data: string; mimeType: string }>,
  pageTexts: Array<{ pageNumber: number; text: string }>,
  fileName: string,
  recoveryScope: string,
  options: ExtractTextOptions = {},
  extraPayload: Record<string, unknown> = {},
): Promise<{ text: string; jobId: string }> {
  let releaseQueue!: () => void;
  const previous = ocrUploadQueue;
  ocrUploadQueue = new Promise<void>((resolve) => { releaseQueue = resolve; });
  await previous.catch(() => undefined);
  try {
    const minimumGapMs = 5000;
    const waitMs = Math.max(0, minimumGapMs - (Date.now() - lastOcrUploadFinishedAt));
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    if (options.signal?.aborted) throw new DOMException('تم إلغاء معالجة الملف.', 'AbortError');
    await options.onStage?.('processing');
    return await runSavedOcrBatchTask(
      images, pageTexts, fileName, recoveryScope,
      options.userId || getActiveLawyerUserId(), options.jobId,
      { onStatus: options.onJobStatus, signal: options.signal, enqueueOnly: options.enqueueOnly, deferQueue: options.deferQueue, onProgress: options.onOcrProgress },
      extraPayload,
    );
  } finally {
    lastOcrUploadFinishedAt = Date.now();
    releaseQueue();
  }
}

async function extractTextFromPdfPageByPage(
  file: File,
  recoveryScope: string,
  options: ExtractTextOptions = {},
): Promise<{ text: string; lastJobId?: string }> {
  let pdfjs: any;
  let workerUrlModule: any;
  try {
    [pdfjs, workerUrlModule] = await Promise.all([
      import('pdfjs-dist/legacy/build/pdf.mjs'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
  } catch (error) {
    console.error('PDF.js module loading failed:', error);
    throw new Error('تعذر تحميل مكوّن قراءة ملفات PDF. حدّث الصفحة ثم أعد رفع الملف. إذا استمرت المشكلة، امسح بيانات الموقع المخزنة مؤقتًا ثم أعد المحاولة.');
  }
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrlModule.default || workerUrlModule;
  const pdfDocument = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    useSystemFonts: true,
    isEvalSupported: false,
  }).promise;

  const imagePages: Array<{ pageNumber: number; base64Data: string; mimeType: string }> = [];
  const textPages: Array<{ pageNumber: number; text: string }> = [];
  const imageOperators = new Set([
    pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject,
    pdfjs.OPS.paintJpegXObject, pdfjs.OPS.paintImageXObjectRepeat,
  ].filter((value: any) => typeof value === 'number'));
  const imageMaskOperator = pdfjs.OPS.paintImageMaskXObject;
  let completedPages = 0;

  try {
    for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
      const page = await pdfDocument.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const pageText = (textContent.items || [])
          .map((item: any) => typeof item?.str === 'string' && item.str ? item.str + (item.hasEOL ? '\n' : ' ') : '')
          .join('')
          .replace(/[\t ]+/g, ' ')
          .replace(/ *\n */g, '\n')
          .trim();

        let containsImage = false;
        try {
          const operatorList = await page.getOperatorList();
          containsImage = (operatorList.fnArray || []).some((operator: number, index: number) => {
            if (imageOperators.has(operator)) return true;
            if (typeof imageMaskOperator !== 'number' || operator !== imageMaskOperator) return false;
            const args = operatorList.argsArray?.[index];
            const image = Array.isArray(args) ? args[0] : args;
            const width = Number(image?.width || image?.bitmap?.width || 0);
            const height = Number(image?.height || image?.bitmap?.height || 0);
            return width >= 64 && height >= 64 && width * height >= 10000;
          });
        } catch (error: any) {
          containsImage = true;
          console.warn(`تعذر فحص الصور داخل صفحة PDF رقم ${pageNumber}:`, error?.message || error);
        }

        // Text-only pages are extracted locally; any page containing an image is rendered and sent through OCR.
        if (!containsImage && pageText) {
          textPages.push({ pageNumber, text: pageText });
          completedPages += 1;
          await options.onPageProgress?.({ completedPages, totalPages: pdfDocument.numPages, percentage: Math.round(completedPages / pdfDocument.numPages * 100), renderedImagePages: imagePages.length });
          continue;
        }

        // Preserve a partial selectable text layer alongside OCR for mixed/scanned pages.
        if (pageText) textPages.push({ pageNumber, text: pageText });

        const initialViewport = page.getViewport({ scale: 1.6 });
        const longestSide = Math.max(initialViewport.width, initialViewport.height);
        const scale = longestSide > 2400 ? 1.6 * (2400 / longestSide) : 1.6;
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d');
        if (!context) throw new Error(`تعذر تجهيز صورة صفحة PDF رقم ${pageNumber}.`);
        context.fillStyle = '#FFFFFF';
        context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: context, viewport }).promise;
        const blob = await new Promise<Blob>((resolve, reject) => {
          canvas.toBlob((value) => value ? resolve(value) : reject(new Error('تعذر تحويل صفحة PDF إلى صورة.')), 'image/jpeg', 0.92);
        });
        canvas.width = 0;
        canvas.height = 0;
        const pageFile = new File([blob], `${file.name.replace(/\.pdf$/i, '')}-page-${pageNumber}.jpg`, { type: 'image/jpeg' });
        // Keep the original compression dimensions, grayscale and quality settings.
        const compressed = await compressAndResizeImage(pageFile, 1800, 0.82);
        imagePages.push({ pageNumber, ...compressed });
        completedPages += 1;
        await options.onPageProgress?.({ completedPages, totalPages: pdfDocument.numPages, percentage: Math.round(completedPages / pdfDocument.numPages * 100), renderedImagePages: imagePages.length });
      } finally {
        page.cleanup?.();
      }
    }

    if (imagePages.length > 100) {
      throw new Error('ملف PDF يحتوي على أكثر من 100 صفحة مصوّرة. قسّمه إلى أجزاء أصغر للحفاظ على إرسال جميع الصور في مهمة واحدة.');
    }

    if (!imagePages.length) {
      const text = textPages.sort((a, b) => a.pageNumber - b.pageNumber).map((page) => page.text).join('\n\n').trim();
      if (!text) throw new Error(`تعذر استخراج نص من ملف PDF "${file.name}".`);
      return { text };
    }
    const totalImageBytes = imagePages.reduce((total, page) => {
      const compact = page.base64Data.replace(/\s/g, '');
      return total + Math.floor(compact.length * 3 / 4) - (compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0);
    }, 0);
    if (totalImageBytes > 20 * 1024 * 1024) {
      throw new Error('حجم صور صفحات PDF بعد الضغط أكبر من الحد الآمن لطلب واحد. قسّم الملف إلى أجزاء أصغر ثم أعد المحاولة.');
    }
    // One durable OCR job carries every scanned page and emits one completion push.
    const task = await runQueuedOcrBatchTask(imagePages, textPages, file.name, recoveryScope, options);
    return { text: task.text, lastJobId: task.jobId };
  } finally {
    await pdfDocument.destroy?.();
  }
}

export async function extractTextFromAnyFile(file: File, recoveryScope = 'general', options: ExtractTextOptions = {}): Promise<ExtractedFileResult> {
  const fileName = file.name;
  const lowerName = fileName.toLowerCase();
  await options.onStage?.('preparing');
  if (options.signal?.aborted) throw new DOMException('تم إلغاء معالجة الملف.', 'AbortError');
  let extractedText = '';
  let backgroundJobId: string | undefined;
  let handwritingStripCount: number | undefined;

  if (fileName.startsWith('~$')) {
    throw new Error(`ملف مؤقت (${fileName}) من وورد. اختر المستند الأصلي.`);
  }

  // 1. الملفات النصية العادية
  if (lowerName.endsWith('.txt')) {
    extractedText = await file.text();
  }
  // 2. ملفات وورد الحديثة docx
  else if (lowerName.endsWith('.docx')) {
    try {
      extractedText = await extractTextFromDocx(file);
    } catch {
      const base64Data = await fileToBase64(file);
      const mimeType = resolveMimeType(file);
      extractedText = await extractTextViaServerOCR(base64Data, mimeType, fileName);
    }
  }
  // 3. ملفات وورد القديمة .doc
  else if (lowerName.endsWith('.doc')) {
    try {
      extractedText = await extractTextFromLegacyDoc(file);
    } catch {
      const base64Data = await fileToBase64(file);
      const mimeType = resolveMimeType(file);
      extractedText = await extractTextViaServerOCR(base64Data, mimeType, fileName);
    }
  }
  // 4. PDF: extract selectable text locally and OCR only pages containing images.
  else if (lowerName.endsWith('.pdf')) {
    const pdfResult = await extractTextFromPdfPageByPage(file, recoveryScope, options);
    extractedText = pdfResult.text;
    backgroundJobId = pdfResult.lastJobId;
  }
  // 5. Images: keep the original compression and durable OCR job path unchanged.
  else if (
    lowerName.endsWith('.jpg') ||
    lowerName.endsWith('.jpeg') ||
    lowerName.endsWith('.png') ||
    lowerName.endsWith('.webp') ||
    lowerName.endsWith('.bmp') ||
    file.type.startsWith('image/')
  ) {
    if (options.handwritingMode === true) {
      const strips = await prepareHandwrittenImageStrips(file);
      handwritingStripCount = strips.length;
      const savedTask = await runQueuedOcrBatchTask(
        strips,
        [],
        fileName,
        recoveryScope,
        options,
        { handwritingMode: '1', handwritingFileMimeType: resolveMimeType(file) },
      );
      extractedText = savedTask.text;
      backgroundJobId = savedTask.jobId;
    } else {
      // Keep the existing printed-image preparation and single-image OCR path unchanged.
      const compressed = await compressAndResizeImage(file, 1800, 0.82);
      const savedTask = await runQueuedOcrTask(
        compressed.base64Data,
        compressed.mimeType,
        fileName,
        recoveryScope,
        options,
      );
      extractedText = savedTask.text;
      backgroundJobId = savedTask.jobId;
    }
  } else {
    try {
      extractedText = await file.text();
    } catch {
      throw new Error(`صيغة الملف (${fileName}) غير مدعومة.`);
    }
  }

  const cleanText = extractedText.trim();
  if (!cleanText && !(options.enqueueOnly && backgroundJobId)) {
    throw new Error(`تعذر استخراج نص من "${fileName}".`);
  }

  return {
    fileName,
    fileType: file.type || lowerName.split('.').pop() || 'unknown',
    text: cleanText,
    previewSnippet: cleanText.slice(0, 200) + (cleanText.length > 200 ? '...' : ''),
    characterCount: cleanText.length,
    ...(backgroundJobId ? { backgroundJobId } : {}),
    ...(handwritingStripCount ? { handwritingStripCount } : {}),
  };
}
