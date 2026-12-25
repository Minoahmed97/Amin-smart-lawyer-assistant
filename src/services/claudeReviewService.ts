import { getSessionToken } from './authService.ts';

type PrivacyEntry = { token: string; original: string };
type ReviewPayload = Record<string, string>;
type ReviewResponse = {
  result: string;
  model: string;
  requestId: string;
  usage: { inputTokens: number; outputTokens: number };
  requestBytes: number;
  requestChars: number;
};
const safePart = (value: string) => String(value || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
const mapKey = (userId: string, reviewId: string) => `amin_claude_privacy_${safePart(userId)}_${safePart(reviewId)}`;
const reviewsKey = (userId: string) => `amin_claude_reviews_${safePart(userId)}`;

function categoryForField(field: string): string | null {
  if (/(?:national.?id|identity.?number|رقم.?قومي|بطاقة.?رقم)/i.test(field)) return 'NATIONAL_ID';
  if (/(?:phone|mobile|telephone|هاتف|موبايل|تليفون)/i.test(field)) return 'PHONE';
  if (/(?:address|العنوان|عنوان)/i.test(field)) return 'ADDRESS';
  if (/(?:case.?number|رقم.?الدعوى|رقم.?القضية|رقم.?الجنحة|رقم.?الاستئناف)/i.test(field)) return 'CASE_NUMBER';
  if (/(?:email|البريد.?الإلكتروني)/i.test(field)) return 'EMAIL';
  if (/(?:client.?name|opponent.?name|party.?name|plaintiff.?name|defendant.?name|applicant.?name|owner.?name|اسم.?الموكل|اسم.?الخصم|اسم.?المدعي|اسم.?المدعى.?عليه|اسم.?الطالب)/i.test(field)) return 'PARTY';
  return null;
}

function preparePayload(payload: ReviewPayload, userId: string, reviewId: string) {
  const candidates: Array<{ original: string; category: string }> = [];
  const add = (value: string, category: string) => {
    const original = value.trim();
    if (original.length < 3 || /^\[[A-Z_]+_\d+\]$/.test(original)) return;
    if (!candidates.some((item) => item.original === original)) candidates.push({ original, category });
  };
  for (const [field, value] of Object.entries(payload)) {
    const category = categoryForField(field);
    if (category) add(value, category);
    const patterns: Array<[RegExp, string]> = [
      [/(?:^|[^\p{L}\p{N}])([0-9٠-٩۰-۹]{14})(?=$|[^\p{L}\p{N}])/gu, 'NATIONAL_ID'],
      [/(?:^|[^\p{L}\p{N}])((?:01|٠١|۰۱)[0125٠١٢٥۰۱۲۵][0-9٠-٩۰-۹]{8})(?=$|[^\p{L}\p{N}])/gu, 'PHONE'],
      [/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, 'EMAIL'],
    ];
    for (const [pattern, kind] of patterns) {
      for (const match of value.matchAll(pattern)) add(match[1] || match[0], kind);
    }
  }
  const counters: Record<string, number> = {};
  const entries: PrivacyEntry[] = candidates.sort((a, b) => b.original.length - a.original.length).map((candidate) => {
    counters[candidate.category] = (counters[candidate.category] || 0) + 1;
    return { original: candidate.original, token: `[${candidate.category}_${String(counters[candidate.category]).padStart(2, '0')}]` };
  });
  const replace = (value: string) => entries.reduce((text, entry) => text.split(entry.original).join(entry.token), value);
  const maskedPayload = Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, replace(value)]));
  const counts = entries.reduce<Record<string, number>>((result, entry) => {
    const kind = entry.token.match(/^\[([A-Z_]+)_\d+\]$/)?.[1] || 'OTHER';
    result[kind] = (result[kind] || 0) + 1;
    return result;
  }, {});
  let status: 'masked' | 'none' | 'unavailable' = entries.length ? 'masked' : 'none';
  if (entries.length) {
    try {
      const serialized = JSON.stringify(entries);
      localStorage.setItem(mapKey(userId, reviewId), serialized);
      if (localStorage.getItem(mapKey(userId, reviewId)) !== serialized) throw new Error('local privacy map unavailable');
    } catch {
      status = 'unavailable';
      return { payload, entries: [] as PrivacyEntry[], status, counts: {} as Record<string, number>, chars: Object.values(payload).join('\n').length, bytes: new TextEncoder().encode(JSON.stringify(payload)).length };
    }
  }
  return {
    payload: maskedPayload,
    entries,
    status,
    counts,
    chars: Object.values(maskedPayload).join('\n').length,
    bytes: new TextEncoder().encode(JSON.stringify(maskedPayload)).length,
  };
}

function restore(text: string, entries: PrivacyEntry[]): string {
  return entries.reduce((value, entry) => value.split(entry.token).join(entry.original), text);
}

function publishStatus(reviewId: string, privacy: ReturnType<typeof preparePayload>) {
  const messages = {
    masked: 'تم حجب البيانات الشخصية التي أمكن اكتشافها محليًا قبل إرسال المراجعة إلى Claude. قد تبقى أسماء أو بيانات داخل النص الحر لم يتمكن النظام من التعرف عليها.',
    none: 'لم يتم اكتشاف بيانات قابلة للحجب. هذا لا يضمن خلو المستند من البيانات الشخصية.',
    unavailable: 'تعذر حفظ خريطة استعادة البيانات محليًا؛ لم يتم الحجب وستستمر المراجعة دون تعطيل.',
  };
  try {
    window.dispatchEvent(new CustomEvent('amin-privacy-status', {
      detail: {
        jobId: reviewId,
        provider: 'Claude',
        status: privacy.status,
        message: messages[privacy.status],
        counts: privacy.counts,
        total: Object.values(privacy.counts).reduce((sum, value) => sum + value, 0),
        phase: 'before-send',
        chars: privacy.chars,
        bytes: privacy.bytes,
      },
    }));
  } catch {}
}

export async function runClaudeLegalReview(payload: ReviewPayload, userId: string): Promise<ReviewResponse> {
  const reviewId = `claude-review-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const privacy = preparePayload(payload, userId, reviewId);
  publishStatus(reviewId, privacy);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getSessionToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch('/api/claude/legal-review', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...privacy.payload, reviewId }),
    cache: 'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || 'تعذرت المراجعة القانونية باستخدام Claude.');
  const result = restore(String(data.result || ''), privacy.entries);
  const restored: ReviewResponse = { ...data, result };
  try {
    const key = reviewsKey(userId);
    const previous = JSON.parse(localStorage.getItem(key) || '[]');
    const rows = Array.isArray(previous) ? previous : [];
    rows.unshift({
      id: reviewId,
      createdAt: new Date().toISOString(),
      input: Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, value])),
      result,
      usage: restored.usage,
      requestBytes: restored.requestBytes,
      requestChars: restored.requestChars,
      model: restored.model,
    });
    localStorage.setItem(key, JSON.stringify(rows.slice(0, 12)));
  } catch (error) {
    console.warn('Claude review local history could not be saved:', error);
  }
  return restored;
}

export function getSavedClaudeReviews(userId: string): Array<{ id: string; createdAt: string; input: ReviewPayload; result: string; usage?: ReviewResponse['usage']; requestBytes?: number; requestChars?: number; model?: string }> {
  try {
    const value = JSON.parse(localStorage.getItem(reviewsKey(userId)) || '[]');
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}
