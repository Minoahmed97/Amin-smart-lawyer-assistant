import { executeWithKeyRotation, GEMINI_MODELS } from '../keyRotation.ts';

type StatuteCitation = {
  law: string;
  article: string;
  paragraph: string;
  quotedTexts: string[];
};

type VerificationResult = {
  law: string;
  article: string;
  status: 'verified' | 'mismatch' | 'unverified';
  citedTexts: string[];
  sourceText: string;
  sourceUrl: string;
  sourceLabel: string;
  reason: string;
};

const normalizeArabic = (value: string) => String(value || '')
  .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
  .replace(/[أإآ]/g, 'ا')
  .replace(/ى/g, 'ي')
  .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
  .replace(/[\s،؛:,.()[\]{}«»"'ـ]/g, '')
  .toLowerCase();

const toAsciiDigits = (value: string) => String(value || '').replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

function extractStatuteCitations(documentText: string): StatuteCitation[] {
  const rows: StatuteCitation[] = [];
  const pattern = /(?:المادة|مادة)\s*(?:رقم\s*)?\(?\s*([0-9٠-٩]{1,4}(?:\s*(?:مكرر|مضافة|معدلة))?)\s*\)?\s*(?:من\s*)?(?:القانون\s*(?:رقم\s*)?([^\n،؛.]{3,100})|من\s+قانون\s+([^\n،؛.]{3,100}))/giu;
  for (const match of documentText.matchAll(pattern)) {
    const index = match.index || 0;
    const paragraph = documentText.slice(Math.max(0, index - 300), Math.min(documentText.length, index + 1400));
    const rawLaw = String(match[2] || match[3] || '').split(/(?:على أن|على أنه|الذي|التي|بشأن|وينص|ونصت|تنص|حيث|ومفاده)/i)[0].trim().replace(/[،؛.\"»]+$/, '');
    const law = `${match[2] ? 'القانون' : 'قانون'} ${rawLaw}`.trim();
    const article = toAsciiDigits(String(match[1] || '').trim());
    const citationOffset = Math.min(300, index);
    const quotedTexts = [...paragraph.matchAll(/[«“"]([^»”"]{20,1800})[»”"]/g)]
      .filter(item => Math.abs(Number(item.index || 0) - citationOffset) <= 1100)
      .sort((a, b) => Math.abs(Number(a.index || 0) - citationOffset) - Math.abs(Number(b.index || 0) - citationOffset))
      .slice(0, 2)
      .map(item => item[1].trim())
      .filter(Boolean);
    const key = law.toLowerCase() + '|' + article;
    if (!rows.some(row => row.law.toLowerCase() + '|' + row.article === key)) {
      rows.push({ law, article, paragraph, quotedTexts });
    } else {
      const existing = rows.find(row => row.law.toLowerCase() + '|' + row.article === key)!;
      existing.quotedTexts.push(...quotedTexts.filter(q => !existing.quotedTexts.includes(q)));
    }
  }
  return rows;
}

function htmlToText(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function isTrustedLegalSource(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'idsc.gov.eg' || host.endsWith('.idsc.gov.eg') ||
      host === 'gov.eg' || host.endsWith('.gov.eg') ||
      host === 'cc.gov.eg' || host.endsWith('.cc.gov.eg') ||
      host === 'manshurat.org' || host.endsWith('.manshurat.org');
  } catch {
    return false;
  }
}

function sourceMatchesLaw(pageText: string, law: string): boolean {
  const digits = law.match(/[0-9٠-٩]+/g) || [];
  const normalizedPage = normalizeArabic(pageText);
  if (digits.length) return digits.every(digit => normalizedPage.includes(toAsciiDigits(digit)));
  const tokens = law.split(/[\s،؛,.()]+/)
    .map(token => normalizeArabic(token))
    .filter(token => token.length >= 4 && !['القانون', 'قانون', 'المصري', 'المصرية'].includes(token));
  return tokens.length > 0 && tokens.some(token => normalizedPage.includes(token));
}

function findArticleText(pageText: string, article: string): string {
  const marker = new RegExp('(?:المادة|مادة)\\s*(?:رقم\\s*)?\\(?\\s*' + article + '\\s*\\)?(?![0-9٠-٩])', 'gi');
  const matches = [...pageText.matchAll(marker)];
  let best = '';
  for (const match of matches) {
    if (match.index === undefined) continue;
    const prefix = pageText.slice(Math.max(0, match.index - 80), match.index);
    const linePrefix = prefix.slice(Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('\r')) + 1);
    if (linePrefix.trim() && !/[؛.]\s*$/.test(linePrefix)) continue;
    const remainder = pageText.slice(match.index, match.index + 7000);
    const nextArticle = remainder.slice(match[0].length).search(/(?:المادة|مادة)\s*(?:رقم\s*)?[0-9٠-٩]{1,4}(?![0-9٠-٩])/i);
    const segment = remainder.slice(0, nextArticle > 0 ? match[0].length + nextArticle : Math.min(remainder.length, 3500)).trim();
    if (segment.length > best.length) best = segment;
  }
  return best;
}

async function searchGoogle(citations: StatuteCitation[], documentContext = '') {
  const list = citations.map((item, index) => `${index + 1}. المادة ${item.article} من ${item.law}`).join('\n');
  const discoveryRequest = `حلل موضوع النزاع الوارد أدناه، وابحث فعلياً باستخدام Google Search عن مواد التشريع المصري المنطبقة عليه. لا تكتف بالمبادئ العامة ولا تطلب من المستخدم أرقام المواد. اختر المواد ذات الصلة المباشرة فقط، وحدد اسم القانون ورقم كل مادة، وانقل النص الحرفي الكامل كما يظهر في المصدر المنشور. لا تعتمد على الذاكرة أو مقتطفات البحث وحدها، ولا تخترع نصاً أو رقماً. أخرج كل مادة بهذا الشكل الحرفي: المادة (رقمها) من القانون (اسمه): «النص الحرفي الكامل». لا تدرج مادة لم تجد لها مصدراً منشوراً يمكن الرجوع إليه.\n\nالإحالات القانونية الموجودة بالفعل في المستند، ويجب البحث عن نصوصها ومراجعتها أيضاً:\n${list || 'لا توجد إحالات صريحة؛ اكتشف المواد المناسبة من موضوع النزاع.'}\n\nموضوع النزاع والمستند: ${documentContext.slice(0, 14000)}`;
  return executeWithKeyRotation(async (ai, _key, model) => {
    const response: any = await ai.models.generateContent({
      model,
      contents: discoveryRequest,
      config: { tools: [{ googleSearch: {} }], temperature: 0 },
    });
    return response;
  }, GEMINI_MODELS, undefined, false, { deadlineAt: Date.now() + 25000 });
}

export type LegalStatuteDiscovery = {
  text: string;
  groundingChunks: any[];
  error?: string;
};

export async function discoverApplicableLegalStatutes(
  documentContext: string,
  diagnostic: { jobId?: string } = {},
): Promise<LegalStatuteDiscovery> {
  const startedAt = Date.now();
  const jobId = String(diagnostic.jobId || '');
  const citations = extractStatuteCitations(documentContext);
  console.info('[legal-statute-discovery] search started', {
    ...(jobId ? { jobId } : {}),
    inputCitationCount: citations.length,
    contextCharacters: documentContext.length,
  });
  try {
    const response: any = await searchGoogle(citations, documentContext);
    const candidate = response?.candidates?.[0] || response?.response?.candidates?.[0];
    const groundingChunks = candidate?.groundingMetadata?.groundingChunks || response?.groundingMetadata?.groundingChunks || [];
    const text = String(response?.text || candidate?.content?.parts?.map((part: any) => part?.text || '').join('') || '').trim();
    const safeChunks = Array.isArray(groundingChunks) ? groundingChunks : [];
    const discoveredCitationCount = extractStatuteCitations(text).length;
    console.info('[legal-statute-discovery] search completed', {
      ...(jobId ? { jobId } : {}),
      durationMs: Date.now() - startedAt,
      responseCharacters: text.length,
      discoveredCitationCount,
      groundingSourceCount: safeChunks.length,
      hasUsableText: Boolean(text),
    });
    return { text, groundingChunks: safeChunks };
  } catch (error: any) {
    console.warn('[legal-statute-discovery] search failed', {
      ...(jobId ? { jobId } : {}),
      durationMs: Date.now() - startedAt,
      status: Number(error?.status || error?.statusCode || error?.code || 0) || undefined,
      errorName: String(error?.name || 'Error').slice(0, 80),
    });
    return { text: '', groundingChunks: [], error: 'تعذر تنفيذ بحث Google عن المواد القانونية قبل الصياغة.' };
  }
}


export async function reviewLegalDocument(documentText: string): Promise<{ document: string; discovery: LegalStatuteDiscovery }> {
  const reviewPrompt = `أنت الآن المراجع القانوني المستقل للمستند التالي بعد انتهاء مرحلة إعداده. هذه مهمة مراجعة لاحقة وليست إعادة صياغة من الصفر.

استخدم Google Search للبحث عن النصوص التشريعية المصرية والأحكام القضائية ذات الصلة، ثم راجع المستند كله:
- افحص كل إحالة قانونية موجودة: اسم القانون ورقم المادة والنص الحرفي ومدى انطباقها على الدفع والوقائع.
- صحح أو استبدل المادة إذا ثبت الخطأ، وأضف السند الناقص فقط إذا تحققت من مصدره وصلته.
- راجع كل حكم قضائي مذكور: لا تُبقِ رقماً أو تاريخاً أو مبدأ منسوباً لمحكمة ما لم يمكن التحقق من مصدره. لا تنشئ أحكاماً أو أرقام طعون أو تواريخ من عندك.
- لا تخترع أو تحرّف أي قانون أو نص أو حكم. لا تعتبر ذاكرتك أو ملخصات نتائج البحث تحققاً. إذا تعذر التحقق، احذف الاقتباس أو الإحالة غير المثبتة، واذكر تعذر التحقق في تقرير المراجعة.
- صحة المادة وحدها لا تكفي؛ اختبر شروط تطبيقها على الوقائع. لا تجعل غياب المستند دليلاً على عدم وقوع الواقعة، ولا تضف وقائع أو أسماء أو تواريخ أو مبالغ.
- حافظ على طلبات المحامي، وبنية المستند، وجميع الوقائع والتفاصيل الصحيحة. لا تختصر المستند ولا تسقط أي جزء منه.
- إذا احتوى المستند على علامات الفصل التقنية [[AMIN_STRATEGY]] و[[AMIN_DOCUMENT]]، فاحتفظ بها حرفياً ولا تحذفها أو تغيّر ترتيبها حتى يتمكن النظام من فصل الأقسام؛ لا تضف علامات جديدة.
- أخرج المستند كاملاً بعد التصحيح، دون شرح خارج المستند ودون إظهار التفكير الداخلي. أضف في نهاية المستند تقريراً موجزاً بعنوان "تقرير المراجعة القانونية" يبين المواد التي صُححت أو أضيفت أو حذفت، والأحكام التي تم التحقق منها أو تعذر التحقق منها، مع روابط المصادر المتاحة. لا تدّعِ التحقق إذا لم يوجد مصدر مباشر.

المستند المطلوب مراجعته:
${documentText}`;
  const response: any = await executeWithKeyRotation(async (ai, _key, model) => {
    return ai.models.generateContent({
      model,
      contents: reviewPrompt,
      config: { tools: [{ googleSearch: {} }], temperature: 0 },
    });
  }, GEMINI_MODELS, undefined, false, { deadlineAt: Date.now() + 180000 });
  const candidate = response?.candidates?.[0] || response?.response?.candidates?.[0];
  const groundingChunks = candidate?.groundingMetadata?.groundingChunks || response?.groundingMetadata?.groundingChunks || [];
  const reviewed = String(response?.text || candidate?.content?.parts?.map((part: any) => part?.text || '').join('') || '').trim();
  if (!reviewed || reviewed.length < Math.min(1000, documentText.length * 0.45)) {
    throw new Error('لم تكتمل المراجعة القانونية أو كانت النتيجة أقصر من المستند الأصلي؛ احتُفظ بالمسودة ولم تُعتمد مراجعة ناقصة.');
  }
  return { document: reviewed, discovery: { text: reviewed, groundingChunks: Array.isArray(groundingChunks) ? groundingChunks : [] } };
}

export async function verifyLegalStatuteTexts(documentText: string, priorDiscovery?: LegalStatuteDiscovery): Promise<{ document: string; report: string }> {
  const documentMarker = '[[AMIN_DOCUMENT]]';
  const documentCloseMarker = '[[/AMIN_DOCUMENT]]';
  const markerStart = documentText.indexOf(documentMarker);
  const markerEnd = markerStart >= 0 ? documentText.indexOf(documentCloseMarker, markerStart + documentMarker.length) : -1;
  const scopeStart = markerStart >= 0 ? markerStart + documentMarker.length : 0;
  const scopeEnd = markerEnd >= scopeStart ? markerEnd : documentText.length;
  let legalDocumentText = documentText.slice(scopeStart, scopeEnd);
  let citations = extractStatuteCitations(legalDocumentText);
  let discoveryText = '';
  let chunks: any[] = [];
  let searchFailure = '';
  try {
    // Reuse the pre-drafting Google Search result when the drafting job supplied it.
    // Standalone callers retain the original post-generation discovery behavior.
    const discovery = priorDiscovery || await discoverApplicableLegalStatutes(legalDocumentText);
    chunks = discovery.groundingChunks || [];
    discoveryText = String(discovery.text || '').trim();
    searchFailure = String(discovery.error || '');
    const discoveredCitations = extractStatuteCitations(discoveryText);
    if (discoveredCitations.length) {
      const known = new Set(citations.map(item => `${item.law.toLowerCase()}|${item.article}`));
      citations.push(...discoveredCitations.filter(item => !known.has(`${item.law.toLowerCase()}|${item.article}`)));
    }
  } catch {
    searchFailure = 'تعذر تنفيذ بحث Google عن المواد القانونية أو الوصول إلى نتائج التحقق.';
  }
  if (!citations.length) {
    const report = JSON.stringify({
      version: 1,
      results: [],
      error: searchFailure || 'لم يُرجع البحث مادة قانونية محددة بصيغة قابلة للتحقق. لم تُنشأ مواد أو أرقام بالتخمين؛ أعد المحاولة أو راجع مصادر التشريع مباشرة.',
    });
    const safeDocument = documentText.slice(0, scopeStart) + legalDocumentText + documentText.slice(scopeEnd);
    return { document: safeDocument, report };
  }

  const sourcesByUrl = new Map<string, { url: string; title: string }>();
  for (const chunk of chunks) {
    const url = String(chunk?.web?.uri || chunk?.retrievedContext?.uri || '');
    if (/^https?:\/\//i.test(url) && !sourcesByUrl.has(url)) {
      sourcesByUrl.set(url, {
        url,
        title: String(chunk?.web?.title || chunk?.retrievedContext?.title || 'مصدر بحث Google'),
      });
    }
  }
  const sources = [...sourcesByUrl.values()];
  const trustedSources = sources.filter((source: any) => isTrustedLegalSource(source.url)).slice(0, 8);
  const sourcePages = (await Promise.all(trustedSources.map(async (source: any) => {
    try {
      let response = await fetch(source.url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AminLegalStatuteVerifier/1.1)' },
        signal: AbortSignal.timeout(7000),
        redirect: 'manual',
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) return null;
        const redirectedUrl = new URL(location, source.url).toString();
        if (!isTrustedLegalSource(redirectedUrl)) return null;
        response = await fetch(redirectedUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AminLegalStatuteVerifier/1.1)' },
          signal: AbortSignal.timeout(7000),
          redirect: 'manual',
        });
      }
      if (!response.ok || !isTrustedLegalSource(response.url || source.url)) return null;
      const contentType = response.headers.get('content-type') || '';
      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > 5_000_000) return null;
      let pageText = '';
      if (/application\/pdf|\.pdf(?:$|[?#])/i.test(contentType + ' ' + response.url)) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength > 5_000_000) return null;
        const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const pdf = await pdfjs.getDocument({ data: bytes, useSystemFonts: true, disableFontFace: true }).promise;
        const pageCount = Math.min(Number(pdf.numPages || 0), 80);
        const pageTexts: string[] = [];
        for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
          const page = await pdf.getPage(pageNumber);
          const content = await page.getTextContent();
          pageTexts.push(content.items.map((item: any) => String(item?.str || '')).filter(Boolean).join('\n'));
        }
        pageText = pageTexts.join('\n');
      } else if (/text\/html|text\/plain|application\/xhtml/i.test(contentType)) {
        const html = await response.text();
        if (html.length > 5_000_000) return null;
        pageText = htmlToText(html);
      } else {
        return null;
      }
      pageText = pageText.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)));
      return { ...source, url: response.url || source.url, pageText };
    } catch {
      return null;
    }
  }))).filter(Boolean) as Array<{ url: string; title: string; pageText: string }>;

  const results: VerificationResult[] = [];
  for (const citation of citations) {
    let matchedSource: { url: string; title: string; pageText: string } | null = null;
    let articleText = '';
    const candidatePages = sourcePages.filter(page => sourceMatchesLaw(page.pageText, citation.law));
    for (const page of candidatePages) {
      const found = findArticleText(page.pageText, citation.article);
      if (found.length > 80) {
        matchedSource = page;
        articleText = found;
        break;
      }
    }

    if (!matchedSource || !articleText) {
      results.push({
        law: citation.law, article: citation.article, status: 'unverified',
        citedTexts: citation.quotedTexts, sourceText: '', sourceUrl: '', sourceLabel: '',
        reason: searchFailure || (candidatePages.length
          ? 'لم يمكن الوصول إلى نص المادة كاملاً في مصدر قانوني موثوق قابل للمقارنة.'
          : 'لم يعثر بحث Google على مصدر قانوني موثوق يعرض نص المادة كاملاً.'),
      });
      continue;
    }

    const comparableQuotes = citation.quotedTexts.filter(quote => normalizeArabic(articleText).includes(normalizeArabic(quote)));
    const substantiveArticleText = articleText.length >= 120 && /[؛؛.،]/.test(articleText);
    const status: VerificationResult['status'] = citation.quotedTexts.length && comparableQuotes.length === citation.quotedTexts.length
      ? 'verified'
      : citation.quotedTexts.length && substantiveArticleText ? 'mismatch' : 'unverified';
    results.push({
      law: citation.law, article: citation.article, status,
      citedTexts: citation.quotedTexts, sourceText: articleText.slice(0, 3200),
      sourceUrl: matchedSource.url, sourceLabel: matchedSource.title,
      reason: status === 'verified'
        ? 'تم العثور على نص المادة في مصدر قانوني موثوق، ومطابقة الاقتباس الوارد في المستند معه بعد تطبيع المسافات وعلامات الترقيم.'
        : status === 'mismatch'
          ? 'نص الاقتباس الوارد في المستند لا يطابق نص المادة المستخرج من الصفحة.'
          : 'لم تتوافر مادة نصية كاملة قابلة للمقارنة أو لا يوجد اقتباس حرفي واضح؛ لذلك لم تُمنح حالة التحقق.',
    });
  }

  let safeLegalDocument = legalDocumentText;
  for (const result of results) {
    if (result.status === 'verified') continue;
    for (const quote of result.citedTexts) {
      if (quote.length >= 20) safeLegalDocument = safeLegalDocument.replaceAll(quote, `[حُجب الاقتباس المنسوب إلى المادة ${result.article} من ${result.law} لعدم ثبوت مطابقته لمصدر موثوق]`);
    }
  }
  const safeDocument = documentText.slice(0, scopeStart) + safeLegalDocument + documentText.slice(scopeEnd);
  const report = JSON.stringify({
    version: 1,
    results,
    ...(discoveryText ? { discoveryPerformed: true } : {}),
    ...(searchFailure ? { error: searchFailure } : {}),
  });

  return { document: safeDocument, report };
}
