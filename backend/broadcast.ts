import { requireAdmin } from './auth.ts';
import { getNeonSql, getPrimaryOwnerId } from './neon.ts';
import { sendAnnouncementPush } from './gemini/jobs.ts';

export interface BroadcastAnnouncement {
  id:string; isActive:boolean; title:string; message:string;
  type:'info'|'urgent'|'offer'|'welcome'; updatedAt:string; actionUrl?:string; actionText?:string;
}
const DEFAULT_BROADCAST:BroadcastAnnouncement={id:'announcement_default',isActive:true,title:'تحديث قضائي عام 2026',message:'تم تفعيل التحديث القضائي الشامل لمحاكم النقض والاستئناف لعام 2026.',type:'welcome',updatedAt:new Date().toLocaleDateString('ar-EG'),actionText:'فتح المنصة',actionUrl:'#home'};
let inMemoryBroadcast:BroadcastAnnouncement={...DEFAULT_BROADCAST};
export function getLocalBroadcast(){return inMemoryBroadcast;}
export function saveLocalBroadcast(value:BroadcastAnnouncement){inMemoryBroadcast=value;}
export async function fetchNeonBroadcast():Promise<BroadcastAnnouncement|null>{
  const sql=getNeonSql();const ownerId=await getPrimaryOwnerId();
  const rows=await sql`SELECT id,is_active,title,message,type,action_text,action_url,updated_at FROM app_broadcast_announcements WHERE owner_id=${ownerId} ORDER BY updated_at DESC LIMIT 1`;
  const r=(rows as any[])[0];if(!r)return null;
  return{id:String(r.id),isActive:r.is_active!==false,title:String(r.title||'إشعار المنظومة القضائية'),message:String(r.message||''),type:(['info','urgent','offer','welcome'].includes(r.type)?r.type:'info'),updatedAt:r.updated_at?new Date(r.updated_at).toLocaleDateString('ar-EG'):'اليوم',actionText:String(r.action_text||''),actionUrl:String(r.action_url||'')};
}
export async function saveNeonBroadcast(value:BroadcastAnnouncement):Promise<boolean>{
  const sql=getNeonSql();const ownerId=await getPrimaryOwnerId();
  await sql`INSERT INTO app_broadcast_announcements(id,owner_id,is_active,title,message,type,action_text,action_url,updated_at) VALUES('global_admin_broadcast',${ownerId},${value.isActive},${value.title},${value.message},${value.type},${value.actionText||''},${value.actionUrl||''},now()) ON CONFLICT(id) DO UPDATE SET owner_id=EXCLUDED.owner_id,is_active=EXCLUDED.is_active,title=EXCLUDED.title,message=EXCLUDED.message,type=EXCLUDED.type,action_text=EXCLUDED.action_text,action_url=EXCLUDED.action_url,updated_at=now()`;
  return true;
}
export default async function handler(req:any,res:any){
  if(req.method==='GET'){try{const cloud=await fetchNeonBroadcast();return res.status(200).json({success:true,broadcast:cloud||getLocalBroadcast()});}catch(error:any){console.warn('Neon broadcast read failed:',error);return res.status(200).json({success:true,broadcast:getLocalBroadcast(),storageAvailable:false});}}
  if(req.method==='POST'){try{requireAdmin(req);const {title,message,type,isActive,actionText,actionUrl}=req.body||{};if(!title?.trim()||!message?.trim())return res.status(400).json({error:'العنوان والرسالة مطلوبان.'});const updated:BroadcastAnnouncement={id:'global_admin_broadcast',isActive:isActive!==false,title:title.trim(),message:message.trim(),type:['info','urgent','offer','welcome'].includes(type)?type:'info',updatedAt:'الآن',actionText:actionText?.trim()||'',actionUrl:actionUrl?.trim()||''};await saveNeonBroadcast(updated);saveLocalBroadcast(updated);if(updated.isActive)await sendAnnouncementPush(updated.title,updated.message,updated.actionUrl||'/');return res.status(200).json({success:true,message:'تم حفظ ونشر الإعلان في قاعدة Neon وإرسال إشعار Push للأجهزة المشتركة.',broadcast:updated});}catch(error:any){return res.status(error?.statusCode||503).json({error:error?.message||'تعذر حفظ الإعلان في Neon.'});}}
  return res.status(405).json({error:'Method Not Allowed'});
}
