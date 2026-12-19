import { requireActiveSession } from './auth.ts';
import { decryptSecret, encryptSecret, getNeonSql } from './neon.ts';
const MAX_MODEL_BYTES=2_000_000;
function parseBody(req:any){if(typeof req.body==='string'){try{return JSON.parse(req.body);}catch{return null;}}return req.body&&typeof req.body==='object'?req.body:null;}
export default async function handler(req:any,res:any){
 try{
  const {session}=await requireActiveSession(req);const sql=getNeonSql();
  if(req.method==='GET'){
   const rows=await sql`SELECT encrypted_payload FROM app_legal_vault_models WHERE owner_id=${session.userId} ORDER BY sort_order,created_at,id`;
   const models=(rows as any[]).map(row=>{try{return JSON.parse(decryptSecret(String(row.encrypted_payload||'')));}catch{return null;}}).filter(Boolean);
   return res.status(200).json({models});
  }
  if(req.method==='POST'){
   const body=parseBody(req);const models=Array.isArray(body?.models)?body.models:[];
   if(models.length>500)return res.status(413).json({error:'عدد نماذج الخزينة تجاوز الحد المسموح.'});
   for(let index=0;index<models.length;index++){
    const model=models[index];if(!model||typeof model!=='object'||Array.isArray(model)||typeof model.id!=='string'||!model.id.trim()||typeof model.content!=='string')return res.status(400).json({error:'بيانات أحد نماذج الخزينة غير صالحة.'});
    const serialized=JSON.stringify(model);if(Buffer.byteLength(serialized,'utf8')>MAX_MODEL_BYTES)return res.status(413).json({error:'حجم أحد نماذج الخزينة تجاوز الحد المسموح.'});
    const encrypted=encryptSecret(serialized);
    await sql`INSERT INTO app_legal_vault_models(id,owner_id,encrypted_payload,sort_order,updated_at) VALUES(${model.id},${session.userId},${encrypted},${index},now()) ON CONFLICT(owner_id,id) DO UPDATE SET encrypted_payload=EXCLUDED.encrypted_payload,sort_order=EXCLUDED.sort_order,updated_at=now()`;
   }
   return res.status(200).json({saved:models.length});
  }
  if(req.method==='DELETE'){
   const id=String(req.query?.id||'').trim();
   if(id)await sql`DELETE FROM app_legal_vault_models WHERE owner_id=${session.userId} AND id=${id}`;
   else await sql`DELETE FROM app_legal_vault_models WHERE owner_id=${session.userId}`;
   return res.status(200).json({success:true});
  }
  return res.status(405).json({error:'Method Not Allowed'});
 }catch(error:any){return res.status(Number(error?.statusCode)||500).json({error:error?.message||'تعذر التعامل مع خزينة النماذج في Neon.'});}
}
