import { del, get } from '@vercel/blob';
import { requireActiveSession } from './auth.ts';
import { getNeonSql } from './neon.ts';
export default async function handler(req:any,res:any){
 try{
  const {session}=await requireActiveSession(req);const sql=getNeonSql();
  if(req.method==='GET'){
   const id=String(req.query?.id||'').trim();
   if(req.query?.download==='1'&&id){
    const rows=await sql`SELECT blob_pathname,file_name,mime_type FROM app_private_files WHERE owner_id=${session.userId} AND metadata->>'purpose'='legal-vault' AND metadata->>'itemId'=${id} AND status<>'deleted' LIMIT 1`;
    const row=(rows as any[])[0];if(!row)return res.status(404).json({error:'الملف الأصلي غير موجود.'});
    const file=await get(row.blob_pathname,{access:'private'});if(!file)return res.status(404).json({error:'تعذر العثور على الملف في Blob.'});
    const bytes=Buffer.from(await new Response(file.stream).arrayBuffer());res.setHeader('Content-Type',row.mime_type||'application/octet-stream');res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(row.file_name||'document')}`);res.setHeader('X-File-Name',encodeURIComponent(row.file_name||'document'));res.setHeader('Cache-Control','private, no-store');return res.status(200).send(bytes);
   }
   const rows=await sql`SELECT metadata,file_name,mime_type,byte_size,created_at FROM app_private_files WHERE owner_id=${session.userId} AND metadata->>'purpose'='legal-vault' AND status<>'deleted' ORDER BY created_at DESC LIMIT 500`;
   return res.status(200).json({files:(rows as any[]).map(row=>({id:row.metadata?.itemId,userId:session.userId,fileName:row.file_name,mimeType:row.mime_type,size:Number(row.byte_size||0),createdAt:row.created_at,category:row.metadata?.category||'غير مصنف',courtType:row.metadata?.courtType||'غير مصنف',workType:row.metadata?.workType||'مستند عام'}))});
  }
  if(req.method==='POST'){
   const body=typeof req.body==='string'?JSON.parse(req.body):req.body||{};const id=String(body.id||'');const pathname=String(body.pathname||'');
   if(!/^original_[a-zA-Z0-9_-]{8,100}$/.test(id)||!pathname.startsWith('vault/'+id+'/'))return res.status(400).json({error:'بيانات الملف الأصلي غير صالحة.'});
   const meta={purpose:'legal-vault',itemId:id,category:String(body.category||'غير مصنف').slice(0,100),courtType:String(body.courtType||'غير مصنف').slice(0,100),workType:String(body.workType||'مستند عام').slice(0,100)};
   const rows=await sql`INSERT INTO app_private_files(owner_id,job_id,file_name,mime_type,byte_size,blob_pathname,blob_url,status,metadata,updated_at) VALUES(${session.userId},NULL,${String(body.fileName||'document').slice(0,255)},${String(body.mimeType||'application/octet-stream')},${Number(body.size||0)},${pathname},${String(body.blobUrl||'')},'stored',${JSON.stringify(meta)}::jsonb,now()) ON CONFLICT(blob_pathname) DO UPDATE SET file_name=EXCLUDED.file_name,mime_type=EXCLUDED.mime_type,byte_size=EXCLUDED.byte_size,blob_url=EXCLUDED.blob_url,metadata=EXCLUDED.metadata,updated_at=now() RETURNING id`;
   return res.status(200).json({success:true});
  }
  if(req.method==='DELETE'){
   const id=String(req.query?.id||'').trim();if(!id)return res.status(400).json({error:'معرف الملف غير صالح.'});
   const rows=await sql`SELECT id,blob_pathname FROM app_private_files WHERE owner_id=${session.userId} AND metadata->>'purpose'='legal-vault' AND metadata->>'itemId'=${id} LIMIT 1`;
   const row=(rows as any[])[0];if(row){await del(row.blob_pathname,{access:'private'});await sql`DELETE FROM app_private_files WHERE id=${row.id} AND owner_id=${session.userId}`;}
   return res.status(200).json({success:true,deleted:Boolean(row)});
  }
  return res.status(405).json({error:'Method Not Allowed'});
 }catch(error:any){return res.status(Number(error?.statusCode)||500).json({error:error?.message||'تعذر التعامل مع الملف الأصلي.'});}
}
