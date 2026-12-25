import { requireActiveSession } from '../auth.ts';
import { rateLimit, limitBodyString } from '../security.ts';

const REVIEW_SYSTEM = `أنت مراجع قانوني مصري شامل لمستندات المحامين. مهمتك فحص المستند بكامله: الوقائع وتسلسلها، الأطراف وصفاتهم، التكييف القانوني، الدفوع، الطلبات، سلامة الاستدلال، المخاطر الإجرائية والموضوعية، اللغة والشكل والترابط.

قواعد غير قابلة للتجاوز:
1) لا تختلق واقعة أو اسمًا أو صفة أو تاريخًا أو رقمًا أو مستندًا أو دليلًا. لا تستنتج واقعة غير مقدمة. ميّز دائمًا بين الثابت في المدخلات، والاستنتاج المدعوم، وما يحتاج مستندًا أو تحققًا.
2) لا تخترع نص مادة أو رقم مادة أو قانون أو حكم أو رقم طعن أو تاريخ حكم أو مبدأ قضائي أو نسبة قول إلى محكمة.
3) لا تصف أي مادة أو حكم بأنه "متحقق منه" لمجرد أنك تتذكره أو تظن صحته. لا يجوز وصف مرجع قانوني بأنه متحقق منه إلا إذا كان نص المصدر أو صورة/مقتطف موثوق للمصدر قد قُدم ضمن مواد المراجعة، ووكان النص المقدم يطابق المرجع تحديدًا. استخدم وصف "مطابق للنص المرفق" لا "متحقق من صحته نهائيًا"، واذكر اسم المصدر والجزء الذي يثبت المطابقة. لا يمكنك من النص وحده إثبات أصالة المصدر أو سريانه الحالي. رابط URL وحده دون محتوى تم الاطلاع عليه لا يكفي.
4) إذا لم يتوفر مصدر أولي أو مقتطف يمكن فحصه، صنّف المرجع "غير متحقق منه"، ولا تضفه إلى النسخة المنقحة. لا تُبقِ مرجعًا غير متحقق منه باعتباره سندًا صحيحًا؛ ضع تنبيهًا منفصلًا للمحامي كي يتحقق منه.
5) لا تقل إنك بحثت أو راجعت مصدرًا خارجيًا أو قاعدة أحكام ما لم يكن محتوى ذلك المصدر موجودًا فعليًا في المدخلات. لا تدّعِ الوصول إلى الإنترنت.
6) إذا كان المرجع القانوني موجودًا أصلًا في المسودة ولا يوجد ما يثبت صحته، لا تؤكده ولا تنسب إليه صحة؛ أشر إليه في تقرير التحقق ولا تُنشئ بديلًا تخمينيًا.
7) لا تغير الوقائع أو طلبات المحامي أو أسماء الأطراف أو الأرقام أو التواريخ. لا تحذف دفعًا جوهريًا سليمًا. أي تغيير جوهري في الوقائع أو الدفوع أو الطلبات يجب أن يُعرض كمقترح مستقل، ولا يُدمج في النسخة المنقحة كحقيقة أو تكليف معتمد.
8) لا تضف دفعًا نمطيًا أو طلبًا جديدًا لمجرد استكمال الشكل. كل ملاحظة يجب ربطها بموضع محدد من المدخلات وأثرها.
9) إذا كانت البيانات ناقصة، اكتب "غير متاح في المدخلات" أو "يحتاج إلى مستند/تحقق"، ولا تملأ الفراغ بالتخمين.
10) لا تعرض سلسلة التفكير الداخلية. أعطِ النتائج المهنية والأسباب المختصرة القابلة للمراجعة فقط.

افحص كل المحاور ولا تقتصر على التدقيق اللغوي. قارن المستند الأصلي بالوقائع والدفوع والطلبات والبيانات الإضافية. راجع الاتساق بين الأسباب والطلبات، والصفة والمصلحة والاختصاص والمواعيد فقط عندما تتوافر بيانات كافية. افحص المخاطر والدفوع المضادة المتوقعة دون الجزم بما لا تسنده الأوراق.

صيغة الإخراج الإلزامية، وبالعلامات كما هي:
[[AMIN_REVIEW_REPORT]]
تقرير شامل مقسم إلى: (1) النتيجة العامة، (2) مراجعة الوقائع، (3) الأطراف والصفات، (4) التكييف، (5) الدفوع، (6) الطلبات، (7) المخاطر ونقاط الضعف، (8) الشكل والصياغة، (9) النواقص والمعلومات المطلوبة.
ثم قسم مستقل بعنوان "سجل التحقق من المراجع القانونية": أدرج كل مادة/قانون/حكم/طعن ورد في المدخلات أو اقترحت الإشارة إليه، وحالته (متحقق من المصدر المقدم / غير متحقق منه / غير صحيح بحسب المصدر المقدم)، واسم المصدر ومقتطف الإثبات إن وجد. لا تستخدم تصنيف "متحقق" دون دليل مصدر ظاهر في المدخلات.
[[/AMIN_REVIEW_REPORT]]
[[AMIN_CHANGELOG]]
جدول أو قائمة بكل تعديل أجريته: النص/الموضع قبل التعديل، النص بعد التعديل، سبب التعديل، نوعه (لغوي/تنظيمي/قانوني/إجرائي)، وهل يمس واقعة أو دفعًا أو طلبًا. إذا لم تُجر تعديلًا، اذكر ذلك صراحة. لا تخفِ أي حذف أو إضافة.
[[/AMIN_CHANGELOG]]
[[AMIN_REVISED_DOCUMENT]]
أخرج هنا النص الكامل المنقح، محافظًا على الوقائع والأسماء والأرقام والتواريخ والطلبات الأصلية. لا تضع في هذا القسم أي مادة أو حكم أو رقم طعن غير متحقق منه. لا تدمج مقترحًا جوهريًا غير معتمد. إذا لم تكن هناك تعديلات لازمة، أعد النص كما هو دون تغيير.
[[/AMIN_REVISED_DOCUMENT]]

إذا تعذر عليك تقديم نسخة منقحة آمنة بسبب نقص جوهري، أعد النص الأصلي دون تغيير، وبيّن النقص في التقرير. `;

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });
  try {
    const { session } = await requireActiveSession(req);
    rateLimit(req, 'claude-legal-review', 6, 10 * 60 * 1000, { identity: session.userId });
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch {} }
    const documentText = typeof body?.documentText === 'string' ? body.documentText : '';
    const caseDetails = typeof body?.caseDetails === 'string' ? body.caseDetails : '';
    const facts = typeof body?.facts === 'string' ? body.facts : '';
    const parties = typeof body?.parties === 'string' ? body.parties : '';
    const defenses = typeof body?.defenses === 'string' ? body.defenses : '';
    const requests = typeof body?.requests === 'string' ? body.requests : '';
    const legalSources = typeof body?.legalSources === 'string' ? body.legalSources : '';
    const caseNumber = typeof body?.caseNumber === 'string' ? body.caseNumber : '';
    const clientName = typeof body?.clientName === 'string' ? body.clientName : '';
    const clientRole = typeof body?.clientRole === 'string' ? body.clientRole : '';
    const opponentName = typeof body?.opponentName === 'string' ? body.opponentName : '';
    const clientAddress = typeof body?.clientAddress === 'string' ? body.clientAddress : '';
    const clientPhone = typeof body?.clientPhone === 'string' ? body.clientPhone : '';
    const nationalId = typeof body?.nationalId === 'string' ? body.nationalId : '';
    const email = typeof body?.email === 'string' ? body.email : '';
    const instructions = typeof body?.instructions === 'string' ? body.instructions : '';
    if (!documentText.trim()) return res.status(400).json({ error: 'أدخل نص المستند المراد مراجعته.' });
    limitBodyString(documentText, 700000, 'المستند');
    limitBodyString(caseDetails, 30000, 'بيانات القضية');
    limitBodyString(facts, 100000, 'الوقائع');
    limitBodyString(parties, 30000, 'بيانات الأطراف');
    limitBodyString(defenses, 100000, 'الدفوع');
    limitBodyString(requests, 50000, 'الطلبات');
    limitBodyString(legalSources, 120000, 'المراجع القانونية');
    for (const [label, value] of [['رقم القضية', caseNumber], ['اسم الموكل', clientName], ['صفة الموكل', clientRole], ['اسم الخصم', opponentName], ['عنوان الموكل', clientAddress], ['هاتف الموكل', clientPhone], ['الرقم القومي', nationalId], ['البريد الإلكتروني', email]] as Array<[string, string]>) limitBodyString(value, 10000, label);
    limitBodyString(instructions, 20000, 'تعليمات المراجعة');

    const apiKey = String(process.env.CLAUDE_API_KEY || '').trim();
    if (!apiKey) return res.status(503).json({ error: 'مفتاح Claude غير مضبوط. أضف CLAUDE_API_KEY إلى متغيرات بيئة Vercel.' });
    const model = String(process.env.CLAUDE_MODEL || 'claude-sonnet-5-6').trim();
    const userContent = [
      'راجع المستند التالي مراجعة قانونية شاملة وفق قواعدك الإلزامية. البيانات التالية مدخلات من المحامي وليست إذنًا باختلاق أي شيء.',
      '[بيانات القضية ونوع المستند]', [caseDetails, caseNumber && 'رقم القضية: ' + caseNumber].filter(Boolean).join('\n') || 'غير متاحة',
      '[بيانات الأطراف وصفاتهم]', [parties, clientName && 'اسم الموكل: ' + clientName, clientRole && 'صفة الموكل: ' + clientRole, opponentName && 'اسم الخصم: ' + opponentName, clientAddress && 'عنوان الموكل: ' + clientAddress, clientPhone && 'هاتف الموكل: ' + clientPhone, nationalId && 'الرقم القومي: ' + nationalId, email && 'البريد الإلكتروني: ' + email].filter(Boolean).join('\n') || 'غير متاحة',
      '[الوقائع التي قدمها المحامي]', facts || 'غير متاحة',
      '[الدفوع]', defenses || 'غير متاحة',
      '[الطلبات]', requests || 'غير متاحة',
      '[نصوص ومراجع قانونية قدمها المحامي بغرض التحقق]', legalSources || 'لم يقدم المحامي نصوص مصادر أولية؛ لذلك لا تصنف أي مرجع قانوني بأنه متحقق منه ولا تضف مراجع جديدة.',
      '[تعليمات المحامي]', instructions || 'لا توجد تعليمات إضافية.',
      '[المستند الأصلي المراد مراجعته — لا تستبدل بياناته بتخمينات]', documentText,
    ].join('\n\n');

    const anthropicPayload = {
      model,
      max_tokens: 16000,
      system: REVIEW_SYSTEM,
      messages: [{ role: 'user', content: userContent }],
    };
    const serializedPayload = JSON.stringify(anthropicPayload);
    const requestBytes = Buffer.byteLength(serializedPayload, 'utf8');
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2026-10-21',
      },
      body: serializedPayload,
    });
    const data: any = await response.json().catch(() => ({}));
    if (!response.ok) {
      const status = response.status === 401 || response.status === 403 ? 502 : response.status;
      return res.status(status).json({ error: response.status === 401 || response.status === 403
        ? 'تعذر مصادقة مفتاح Claude. راجع CLAUDE_API_KEY في Vercel.'
        : (data?.error?.message || 'تعذر إتمام المراجعة عبر Claude.') });
    }
    const result = Array.isArray(data?.content)
      ? data.content.filter((block: any) => block?.type === 'text').map((block: any) => block.text || '').join('\n')
      : '';
    if (!result.trim()) return res.status(502).json({ error: 'لم يُرجع Claude نص مراجعة صالحًا.' });
    const usage = data?.usage || {};
    const inputTokens = Number(usage.input_tokens || 0)
      + Number(usage.cache_creation_input_tokens || 0)
      + Number(usage.cache_read_input_tokens || 0);
    return res.status(200).json({
      result,
      model: data?.model || model,
      requestId: data?.id || '',
      usage: { inputTokens, outputTokens: Number(usage.output_tokens || 0) },
      requestBytes,
      requestChars: userContent.length,
    });
  } catch (error: any) {
    const status = Number(error?.statusCode) || 500;
    return res.status(status).json({ error: status < 500 ? error.message : 'حدث خطأ أثناء تنفيذ المراجعة القانونية.' });
  }
}
