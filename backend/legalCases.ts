import { requireActiveSession } from './auth.ts';
import { decryptSecret, encryptSecret, getNeonSql } from './neon.ts';

const MAX_CASE_BYTES=240_000;
const CASE_ID_PATTERN=/^[a-zA-Z0-9_-]{8,120}$/;
function parseBody(req:any){if(typeof req.body==='string'){try{return JSON.parse(req.body);}catch{return null;}}return req.body&&typeof req.body==='object'?req.body:null;}
function decodeCaseData(value:any){if(typeof value==='string'){try{return JSON.parse(decryptSecret(value));}catch{return null;}}return value;}
export default async function handler(req:any,res:any){
 try{
  if(!['GET','POST','DELETE'].includes(req.method)){res.setHeader('Allow','GET, POST, DELETE');return res.status(405).json({error:'طريقة الطلب غير مدعومة.'});}
  const {session}=await requireActiveSession(req);const ownerId=session.userId;const sql=getNeonSql();
  if(req.method==='GET'){
   const caseId=String(req.query?.caseId||'').trim();if(caseId&&!CASE_ID_PATTERN.test(caseId))return res.status(400).json({error:'معرف ملف القضية غير صالح.'});
   const rows=caseId
    ? await sql`SELECT case_id,case_data,created_at,updated_at FROM legal_case_files WHERE owner_id=${ownerId} AND case_id=${caseId} ORDER BY updated_at DESC LIMIT 1`
    : await sql`SELECT case_id,case_data,created_at,updated_at FROM legal_case_files WHERE owner_id=${ownerId} ORDER BY updated_at DESC LIMIT 100`;
   return res.status(200).json({cases:(rows as any[]).map(row=>({...row,case_data:decodeCaseData(row.case_data)})).filter(row=>row.case_data)});
  }
  if(req.method==='DELETE'){
   const caseId=String(req.query?.caseId||'').trim();if(!CASE_ID_PATTERN.test(caseId))return res.status(400).json({error:'معرف ملف القضية غير صالح.'});
   const rows=await sql`DELETE FROM legal_case_files WHERE owner_id=${ownerId} AND case_id=${caseId} RETURNING case_id`;
   return res.status(200).json({success:true,deleted:(rows as any[]).length>0});
  }
  const body=parseBody(req);const caseId=String(body?.caseId||'').trim();const caseData=body?.caseData;
  if(!CASE_ID_PATTERN.test(caseId)||!caseData||typeof caseData!=='object'||Array.isArray(caseData))return res.status(400).json({error:'بيانات ملف القضية أو معرفه غير صالحة.'});
  if(String(caseData.caseId||'')!==caseId||Number(caseData.schemaVersion)!==1)return res.status(400).json({error:'معرف ملف القضية أو إصدار بياناته غير متطابق.'});
  const serialized=JSON.stringify(caseData);if(Buffer.byteLength(serialized,'utf8')>MAX_CASE_BYTES)return res.status(413).json({error:'حجم ملف القضية تجاوز الحد المسموح. اختصر محتوى المستندات قبل الحفظ.'});
  const encrypted=encryptSecret(serialized);
  const rows=await sql`INSERT INTO legal_case_files(owner_id,case_id,case_data,updated_at) VALUES(${ownerId},${caseId},${JSON.stringify(encrypted)}::jsonb,now()) ON CONFLICT(owner_id,case_id) DO UPDATE SET case_data=EXCLUDED.case_data,updated_at=now() RETURNING case_id,case_data,created_at,updated_at`;
  const row=(rows as any[])[0];return res.status(200).json({success:true,case:row?{...row,case_data:decodeCaseData(row.case_data)}:null});
 }catch(error:any){const status=Number(error?.statusCode)||503;console.error('Neon legal case operation failed:',error);return res.status(status).json({error:status<500?(error?.message||'تعذر تنفيذ الطلب.'):'حدث خطأ أثناء التعامل مع ملف القضية في Neon.'});}
}
