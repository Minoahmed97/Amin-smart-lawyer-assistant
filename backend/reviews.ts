import { randomUUID } from 'node:crypto';
import { requireSession } from './auth.ts';
import { rateLimit, limitBodyString } from './security.ts';
import { getNeonSql, getPrimaryOwnerId } from './neon.ts';

export interface CommunityReview {
  id:string; authorName:string; role:string; governorate:string;
  type:'review'|'announcement'|'recommendation'; rating:number; content:string; createdAt:string;
}
const SEED_REVIEWS:CommunityReview[]=[
{id:'rev_seed_1',authorName:'أحمد محمود عبد العال',role:'محامٍ بالنقض',governorate:'القاهرة',type:'recommendation',rating:5,content:'المنصة ممتازة في تفكيك المذكرات واستخراج الثغرات الموضوعية بدقة تفوق التوقعات.',createdAt:'منذ يومين'},
{id:'rev_seed_2',authorName:'مروان الشافعي',role:'محامٍ استئناف',governorate:'الإسكندرية',type:'review',rating:5,content:'صياغة المذكرات مطابقة تماماً للأصول القضائية وقواعد محكمة النقض المصرية.',createdAt:'منذ 3 أيام'},
{id:'rev_seed_3',authorName:'ياسر كمال الدين',role:'مستشار قانوني',governorate:'الجيزة',type:'announcement',rating:5,content:'تم تفعيل التحديث القضائي الشامل وربط محاكم مجلس الدولة والاستئناف لعام 2026.',createdAt:'منذ أسبوع'},
{id:'rev_seed_4',authorName:'د. سمير النجار',role:'محامٍ بالنقض والدستورية العليا',governorate:'الدقهلية',type:'review',rating:5,content:'منظومة رصينة تحفظ خصوصية المحامي وتنجز إعداد الدفوع في ثوانٍ معدودة.',createdAt:'منذ أسبوع'}
];
function mapReview(row:any):CommunityReview{return{id:String(row.id),authorName:String(row.author_name||''),role:String(row.role||'محامٍ'),governorate:String(row.governorate||'القاهرة'),type:(['review','announcement','recommendation'].includes(row.type)?row.type:'review'),rating:Number(row.rating)||5,content:String(row.content||''),createdAt:row.created_at?new Date(row.created_at).toLocaleDateString('ar-EG'):'حديثاً'};}
export async function fetchNeonReviews():Promise<CommunityReview[]>{const sql=getNeonSql();const ownerId=await getPrimaryOwnerId();const rows=await sql`SELECT id,author_name,role,governorate,type,rating,content,created_at FROM app_community_reviews WHERE owner_id=${ownerId} ORDER BY created_at DESC LIMIT 50`;return (rows as any[]).map(mapReview);}
export async function saveReviewToNeon(review:Omit<CommunityReview,'id'|'createdAt'>):Promise<boolean>{const sql=getNeonSql();const ownerId=await getPrimaryOwnerId();await sql`INSERT INTO app_community_reviews(id,owner_id,author_name,role,governorate,type,rating,content) VALUES(${'rev_'+randomUUID()},${ownerId},${review.authorName},${review.role},${review.governorate},${review.type},${review.rating},${review.content})`;return true;}
export default async function handler(req:any,res:any){
  if(req.method==='GET'){try{const reviews=await fetchNeonReviews();return res.status(200).json({success:true,reviews:reviews.length?reviews:SEED_REVIEWS});}catch(error:any){console.error('Neon reviews read failed:',error);return res.status(200).json({success:true,reviews:SEED_REVIEWS,storageAvailable:false});}}
  if(req.method==='POST'){try{requireSession(req);rateLimit(req,'reviews-post',3,60*60*1000);const {authorName,role,governorate,type,rating,content}=req.body||{};limitBodyString(authorName,120,'الاسم');limitBodyString(role,120,'الصفة');limitBodyString(governorate,80,'المحافظة');limitBodyString(content,4000,'التقييم');if(!authorName?.trim()||!content?.trim())return res.status(400).json({error:'الاسم والمحتوى مطلوبان.'});const review={authorName:authorName.trim(),role:(role||'محامٍ').trim(),governorate:(governorate||'القاهرة').trim(),type:(['review','announcement','recommendation'].includes(type)?type:'review') as CommunityReview['type'],rating:Number.isFinite(Number(rating))&&Number(rating)>=1&&Number(rating)<=5?Math.floor(Number(rating)):5,content:content.trim()};await saveReviewToNeon(review);return res.status(201).json({success:true,review:{...review,id:'rev_saved',createdAt:'الآن'}});}catch(e:any){return res.status(e?.statusCode||503).json({error:e?.message||'تعذر حفظ التقييم في Neon.'});}}
  return res.status(405).json({error:'Method Not Allowed'});
}
