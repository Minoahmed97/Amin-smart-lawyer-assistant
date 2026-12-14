export interface CommunityReview {
  id: string;
  authorName: string;
  role: string;
  governorate: string;
  type: 'review' | 'announcement' | 'recommendation';
  rating: number;
  content: string;
  createdAt: string;
}

const LOCAL_STORAGE_KEY = 'judicial_community_reviews';
const INITIAL_FALLBACK_REVIEWS: CommunityReview[] = [];

function readReviews(): CommunityReview[] {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export async function fetchAllReviews(): Promise<CommunityReview[]> {
  return readReviews();
}

export async function submitNewReview(
  reviewData: Omit<CommunityReview, 'id' | 'createdAt'>
): Promise<{ success: boolean; message: string; review?: CommunityReview }> {
  const localItem: CommunityReview = {
    id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    ...reviewData,
    createdAt: new Date().toISOString(),
  };
  try {
    const list = readReviews();
    list.unshift(localItem);
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(list));
    return { success: true, message: 'تم حفظ التقييم محلياً على هذا الجهاز.', review: localItem };
  } catch {
    return { success: false, message: 'تعذر الحفظ المحلي. تحقق من مساحة التخزين في المتصفح.' };
  }
}
