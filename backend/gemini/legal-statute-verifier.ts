import { generateDeepLegalResponse } from './counter-brief.ts';

type ReviewConnection = {
  resumeGeminiKey?: string;
  resumeGeminiModel?: string;
};

/**
 * Round two is the same Gemini generation pipeline as round one.
 * Its only functional difference is the review/edit instruction and the first-pass document.
 */
export async function reviewLegalDocument(
  documentText: string,
  connection: ReviewConnection = {},
): Promise<{ document: string }> {
  const reviewPrompt = `[مهمة المراجعة والتعديل على المستند نفسه]
أنت الآن تنفذ الجولة الثانية من نفس مهمة إعداد المستند. لا تنشئ مستنداً جديداً ولا تضف نتيجة مستقلة إلى المستند السابق؛ المطلوب أن تراجع المستند المرسل وتعيد إخراجه كاملاً بعد إجراء التعديلات اللازمة عليه فقط.

المراجعة المطلوبة:
1. راجع كل نص قانوني ورقم مادة واسم تشريع وارد في المستند، وصحح ما تعرف يقيناً أنه غير صحيح أو غير منطبق على الوقائع.
2. أضف نص المادة أو السند التشريعي أو الحكم القضائي فقط إذا كنت واثقاً من صحة بياناته وصلته المباشرة بالمسألة والوقائع. لا تضف إحالات لمجرد التشابه العام.
3. لا تختلق أو تخمّن نص قانون أو رقم مادة أو رقم قانون أو رقم طعن أو تاريخ حكم أو اسم محكمة أو مبدأ قضائي. إذا لم تكن متأكداً فلا تضف الإحالة ولا تدّعِ التحقق منها.
4. لا تدّعِ إجراء بحث خارجي أو مراجعة مصدر مباشر. هذه الجولة مراجعة للمستند اعتماداً على محتواه ومعرفتك فقط.
5. لا تضف وقائع أو أسماء أو صفات أو تواريخ أو مبالغ أو مستندات أو طلبات غير موجودة في المستند. حافظ على جميع الوقائع والتفاصيل الصحيحة.
6. عدّل مواضع الخلل داخل المستند نفسه، ولا تكتفِ بكتابة ملاحظات أو قائمة اقتراحات. إذا لم يحتج موضع إلى تعديل فاتركه كما هو.
7. حافظ على نوع المستند وتسلسله وبنيته وجميع أقسامه ودفوعه وطلباته. لا تختصره ولا تحذف جزءاً جوهرياً ولا تكرر المستند أو تضف تقرير مراجعة منفصلاً.
8. احتفظ حرفياً بعلامات الفصل التقنية الموجودة مثل [[AMIN_STRATEGY]] و[[/AMIN_STRATEGY]] و[[AMIN_DOCUMENT]] و[[/AMIN_DOCUMENT]]، وبترتيبها كما وردت.
9. أخرج نسخة واحدة كاملة ونهائية من المستند بعد التعديل، لا تخرج شرحاً خارج المستند ولا تقريراً مستقلاً ولا جدول تحقق.

[المستند الأساسي المطلوب تعديله]
${documentText}`;

  const startedAt = Date.now();
  console.info('[legal-review] Gemini second generation request prepared', {
    documentCharacters: documentText.length,
    promptCharacters: reviewPrompt.length,
    estimatedInputTokens: Math.ceil(reviewPrompt.length / 4),
    preferredConnectionAvailable: Boolean(connection.resumeGeminiKey && connection.resumeGeminiModel),
  });

  try {
    const reviewed = await generateDeepLegalResponse(reviewPrompt, () => {}, {
      resumeGeminiKey: connection.resumeGeminiKey,
      resumeGeminiModel: connection.resumeGeminiModel,
      continuationContext: reviewPrompt,
      deadlineAt: Date.now() + 270000,
    });
    const reviewedText = String(reviewed || '').trim();
    if (!reviewedText || reviewedText.length < Math.min(1000, documentText.length * 0.45)) {
      throw new Error('لم تكتمل مراجعة المستند وتعديله في الجولة الثانية؛ احتُفظ بالمسودة الأولى ولم تُعتمد نتيجة ناقصة.');
    }
    console.info('[legal-review] Gemini second generation completed', {
      durationMs: Date.now() - startedAt,
      originalCharacters: documentText.length,
      reviewedCharacters: reviewedText.length,
    });
    return { document: reviewedText };
  } catch (error: any) {
    console.warn('[legal-review] Gemini second generation failed', {
      durationMs: Date.now() - startedAt,
      error: String(error?.message || error).slice(0, 400),
    });
    throw error;
  }
}
