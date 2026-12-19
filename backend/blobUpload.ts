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
   onBeforeGenerateToken:async(pathname:string,clientPayload?:string)=>{
    const {session}=await requireActiveSession(req);const parts=pathname.split('/');
    const payload=clientPayload?JSON.parse(clientPayload):{};
    const isOcr=parts.length===3&&parts[0]==='ocr'&&/^[0-9a-f-]{36}$/i.test(parts[1]);
    const isVault=parts.length===3&&parts[0]==='vault'&&/^original_[a-zA-Z0-9_-]{8,100}$/.test(parts[1]);
    if((!isOcr&&!isVault)||!/^[a-zA-Z0-9._-]{1,120}$/.test(parts[2]))throw new Error('مسار رفع الملف غير مصرح به.');
    const ownerId=await getPrimaryOwnerId();
    const meta=isOcr?{purpose:'ocr',jobId:parts[1],fileName:String(payload.fileName||parts[2]).slice(0,255),fileSize:Number(payload.fileSize||0)}:{purpose:'legal-vault',itemId:parts[1],fileName:String(payload.fileName||parts[2]).slice(0,255),fileSize:Number(payload.fileSize||0),category:String(payload.category||'غير مصنف').slice(0,100),courtType:String(payload.courtType||'غير مصنف').slice(0,100),workType:String(payload.workType||'مستند عام').slice(0,100)};
    return {maximumSizeInBytes:isOcr?50*1024*1024:100*1024*1024,allowedContentTypes:['application/pdf','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','image/jpeg','image/png','image/webp','image/bmp','application/octet-stream'],addRandomSuffix:false,tokenPayload:JSON.stringify({ownerId,...meta})};
   },
   onUploadCompleted:async({blob,tokenPayload}:any)=>{
    const meta=JSON.parse(tokenPayload||'{}');const sql=getNeonSql();
    await sql`INSERT INTO app_private_files(owner_id,job_id,file_name,mime_type,byte_size,blob_pathname,blob_url,status,metadata,updated_at) VALUES(${meta.ownerId},${meta.jobId||null},${meta.fileName||blob.pathname.split('/').pop()||'document'},${blob.contentType||'application/octet-stream'},${Number(meta.fileSize||0)},${blob.pathname},${blob.url},'stored',${JSON.stringify({purpose:meta.purpose,itemId:meta.itemId||null,category:meta.category||null,courtType:meta.courtType||null,workType:meta.workType||null})}::jsonb,now()) ON CONFLICT(blob_pathname) DO UPDATE SET byte_size=EXCLUDED.byte_size,mime_type=EXCLUDED.mime_type,metadata=EXCLUDED.metadata,updated_at=now()`;
   }
  });
  return res.status(200).json(result);
 }catch(error:any){return res.status(Number(error?.statusCode)||400).json({error:error?.message||'تعذر اعتماد رفع الملف إلى التخزين الخاص.'});}
}
