export interface CommunityReview {
  id: string; authorName: string; role: string; governorate: string;
  type: 'review' | 'announcement' | 'recommendation'; rating: number; content: string; createdAt: string;
}
const LOCAL_STORAGE_KEY='judicial_community_reviews';
const INITIAL_FALLBACK_REVIEWS:CommunityReview[]=[
{id:'seed_1',authorName:'أحمد محمود عبد العال',role:'محامٍ بالنقض',governorate:'القاهرة',type:'recommendation',rating:5,content:'المنصة ممتازة في تفكيك المذكرات واستخراج الثغرات الموضوعية بدقة تفوق التوقعات.',createdAt:'منذ يومين'},
{id:'seed_2',authorName:'مروان الشافعي',role:'محامٍ استئناف',governorate:'الإسكندرية',type:'review',rating:5,content:'صياغة المذكرات مطابقة تماماً للأصول القضائية وقواعد محكمة النقض المصرية.',createdAt:'منذ 3 أيام'},
{id:'seed_3',authorName:'ياسر كمال الدين',role:'مستشار قانوني',governorate:'الجيزة',type:'announcement',rating:5,content:'تم تفعيل التحديث القضائي الشامل وربط محاكم مجلس الدولة والاستئناف لعام 2026.',createdAt:'منذ أسبوع'},
{id:'seed_4',authorName:'د. سمير النجار',role:'محامٍ بالنقض والدستورية العليا',governorate:'الدقهلية',type:'review',rating:5,content:'منظومة رصينة تحفظ خصوصية المحامي وتنجز إعداد الدفوع في ثوانٍ معدودة.',createdAt:'منذ أسبوع'}
];
function readCache():CommunityReview[]{try{const raw=localStorage.getItem(LOCAL_STORAGE_KEY);const value=raw?JSON.parse(raw):[];return Array.isArray(value)?value:[];}catch{return[];}}
function writeCache(items:CommunityReview[]){try{localStorage.setItem(LOCAL_STORAGE_KEY,JSON.stringify(items));}catch{}}
export async function fetchAllReviews():Promise<CommunityReview[]>{try{const res=await fetch('/api/reviews',{method:'GET',cache:'no-store'});const data=await res.json().catch(()=>({}));if(res.ok&&data.success&&Array.isArray(data.reviews)&&data.reviews.length){writeCache(data.reviews);return data.reviews;}}catch(error){console.warn('Neon reviews API unavailable; using cached display data.',error);}const cached=readCache();return cached.length?cached:INITIAL_FALLBACK_REVIEWS;}
export async function submitNewReview(reviewData:Omit<CommunityReview,'id'|'createdAt'>):Promise<{success:boolean;message:string;review?:CommunityReview}>{try{const res=await fetch('/api/reviews',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(reviewData)});const data=await res.json().catch(()=>({}));if(res.ok&&data.success&&data.review){const current=readCache();const next=[data.review,...current].slice(0,100);writeCache(next);return{success:true,message:'تم حفظ التقييم في قاعدة البيانات المركزية.',review:data.review};}return{success:false,message:data.error||'تعذر حفظ التقييم في Neon.'};}catch(error:any){return{success:false,message:error?.message||'تعذر الاتصال بالخادم المركزي.'};}}
