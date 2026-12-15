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
    let batchImages: Array<{ pageNumber: number; mimeType: s���q�^