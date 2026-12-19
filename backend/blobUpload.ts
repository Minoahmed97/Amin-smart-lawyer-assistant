import { handleUpload } from '@vercel/blob/client';
import { requireActiveSession } from './auth.ts';
import { getNeonSql, getPrimaryOwnerId } from './neon.ts';

export default async function blobUploadHandler(req:any,res:any){
 if(req.method!=='POST')return res.status(405).json({error:'Method Not Allowed'});
 try{
  const body=typeof req.body==='string'?JSON.parse(req.body):req.body||{};
  const headers=new Headers();
  for(const [key,value] of Object.entries(req.headers||{})){if(typeof value==='string')headers.set(key,value);else if(Array.isArray(value))headers.set(key,value.join(', '));}
  const request=new Request('https://'+String(req.headers?.host||'localhost')+'/api/blob-upload',{method:'POST',headers});
  const result=await handleUpload({
   body,request,
   onBeforeGenerateToken:async(pathname:string)=>{
    const {session}=await requireActiveSession(req);
    const parts=pathname.split('/');
    if(parts.length!==4||parts[0]!=='ocr'||parts[1]!==session.userId||!/^[0-9a-f-]{36}$/i.test(parts[2])||!/^[a-zA-Z0-9._-]{1,120}$/.test(parts[3]))throw new Error('مسار رفع الملف غير مصرح به.');
    const ownerId=await getPrimaryOwnerId();
    return {allowedContentTypes:['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','image/jpeg','image/png','image/webp','image/bmp','application/octet-stream'],addRandomSuffix:false,tokenPayload:JSON.stringify({ownerId,jobId:parts[2]})};
   },
   onUploadCompleted:async({blob,tokenPayload}:any)=>{
    const meta=JSON.parse(tokenPayload||'{}');const sql=getNeonSql();
    await sql`INSERT INTO app_private_files(owner_id,job_id,file_name,mime_type,byte_size,blob_pathname,blob_url,status,metadata,updated_at) VALUES(${meta.ownerId},NULL,${blob.pathname.split('/').pop()||'document'},${blob.contentType||'application/octet-stream'},${Number(blob.size||0)},${blob.pathname},${blob.url},'stored',${JSON.stringify({uploadedBy:'owner',jobId:meta.jobId})}::jsonb,now()) ON CONFLICT(blob_pathname) DO UPDATE SET byte_size=EXCLUDED.byte_size,mime_type=EXCLUDED.mime_type,updated_at=now()`;
   }
  });
  return res.status(200).json(result);
 }catch(error:any){return res.status(Number(error?.statusCode)||400).json({error:error?.message||'تعذر اعتماد رفع الملف إلى التخزين الخاص.'});}
}
