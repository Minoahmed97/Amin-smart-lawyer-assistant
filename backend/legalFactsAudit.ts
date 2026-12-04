import { requireActiveSession } from './auth.ts';
import { rateLimit, limitBodyString } from './security.ts';
import { auditFactCompleteness } from './gemini/legal-facts-completeness.ts';

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
  try {
    await requireActiveSession(req);
    rateLimit(req, 'legal-facts-audit', 30, 10 * 60 * 1000);
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch { body = null; }
    }
    const sources = Array.isArray(body?.sources) ? body.sources : [];
    const generatedText = typeof body?.generatedText === 'string' ? body.generatedText : '';
    if (!sources.length || !generatedText.trim()) {
      return res.status(400).json({ error: 'يلزم إرسال مصادر الوقائع والنص الناتج للمراجعة.' });
    }
    for (const source of sources) {
      limitBodyString(source?.text, 20_000_000, 'مصدر الوقائع');
    }
    limitBodyString(generatedText, 20_000_000, 'النص الناتج');
    const audit = auditFactCompleteness(sources, generatedText);
    return res.status(200).json({
      ...audit,
      notice: 'هذه مراجعة آلية لمؤشرات الأسماء والتواريخ والمبالغ وأرقام المستندات. قد لا تلتقط كل الوقائع الدلالية، وكل عنصر مفقود يحتاج مراجعة بشرية قبل اعتباره ساقطاً.',
    });
  } catch (error: any) {
    const status = Number(error?.statusCode);
    return res.status(Number.isInteger(status) && status >= 400 && status < 600 ? status : 500)
      .json({ error: error?.message || 'تعذرت مراجعة اكتمال الوقائع.' });
  }
}
