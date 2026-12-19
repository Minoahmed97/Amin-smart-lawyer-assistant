import { upload } from '@vercel/blob/client';
import { getSessionToken } from '../services/authService.ts';

export interface LegalVaultOriginalFile {
 id:string; userId:string; fileName:string; mimeType:string; size:number; createdAt:string;
 category:string; courtType:string; workType:string; blob:Blob;
}
function classify(fileName:string,text:string){
 const value=(fileName+' '+text.slice(0,12000)).toLowerCase();const has=(...terms:string[])=>terms.some(term=>value.includes(term.toLowerCase()));
 let courtType='غير مصنف';if(has('مجلس الدولة','محكمة القضاء الإداري','المحكمة الإدارية العليا','هيئة مفوضي الدولة','قضاء إداري'))courtType='مجلس الدولة';else if(has('محكمة النقض','محكمة الاستئناف','محكمة الأسرة','المحكمة الابتدائية','المحكمة الجزئية','القضاء العادي'))courtType='القضاء العادي';
 let workType='مستند عام';if(has('طعن بالنقض','أسباب الطعن بالنقض'))workType='طعن بالنقض';else if(has('استئناف','محكمة الاستئناف'))workType='استئناف';else if(has('انضباط','مجلس تأديب','جزاء تأديبي'))workType='انضباط / تأديب';else if(has('إعلان على يد محضر','إعلان رسمي','إنذار رسمي'))workType='إعلان / إنذار';else if(has('صحيفة دعوى','المدعي','المدعى عليه'))workType='صحيفة دعوى';else if(has('مذكرة بدفاع','مذكرة دفاع','الطلبات الختامية'))workType='مذكرة بدفاع';
 let category=courtType;if(workType.includes('طعن')||workType==='استئناف')category=workType;else if(workType.includes('انضباط'))category='انضباط';else if(workType.includes('إعلان'))category='إعلانات';
 return{category,courtType,workType};
}
function headers(){const token=getSessionToken();return token?{Authorization:'Bearer '+token}:{};}
export async function saveLegalVaultOriginalFile(file:File,userId:string,extractedText=''):Promise<LegalVaultOriginalFile>{
 const classified=classify(file.name,extractedText);const id='original_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,9);
 const pathname='vault/'+id+'/'+file.name.replace(/[^a-zA-Z0-9._-]/g,'_').slice(-120);
 const blob=await upload(pathname,file,{access:'private',handleUploadUrl:'/api/blob-upload',headers:headers(),contentType:file.type||'application/octet-stream',multipart:true,clientPayload:JSON.stringify({...classified,fileName:file.name,fileSize:file.size})});
 const record:LegalVaultOriginalFile={id,userId,fileName:file.name,mimeType:file.type||'application/octet-stream',size:file.size,createdAt:new Date().toISOString(),...classified,blob:new Blob([])};
 const token=getSessionToken();if(!token)throw new Error('جلسة الحساب غير متاحة؛ يرجى تسجيل الدخول من جديد.');
 const response=await fetch('/api/legal-vault-files',{method:'POST',headers:{...headers(),'Content-Type':'application/json'},body:JSON.stringify({id,pathname:blob.pathname,blobUrl:blob.url,fileName:file.name,mimeType:record.mimeType,size:file.size,createdAt:record.createdAt,...classified})});
 if(!response.ok)throw new Error('تم رفع الملف لكن تعذر حفظ بياناته في Neon.');
 return record;
}
export async function getLegalVaultOriginalFiles(_userId:string):Promise<LegalVaultOriginalFile[]>{
 const response=await fetch('/api/legal-vault-files',{headers:headers(),cache:'no-store'});const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data?.error||'تعذر استرجاع الملفات الأصلية من Neon.');
 return (Array.isArray(data.files)?data.files:[]).map((row:any)=>({...row,blob:new Blob([])}));
}
export async function downloadLegalVaultOriginalFile(id:string,_userId:string):Promise<void>{
 const response=await fetch('/api/legal-vault-files?id='+encodeURIComponent(id)+'&download=1',{headers:headers(),cache:'no-store'});
 if(!response.ok)throw new Error('تعذر تنزيل الملف الأصلي من Vercel Blob.');
 const blob=await response.blob();const rawName=response.headers.get('x-file-name')||'document';const name=decodeURIComponent(rawName);const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export async function deleteLegalVaultOriginalFile(id:string,_userId:string):Promise<void>{
 const response=await fetch('/api/legal-vault-files?id='+encodeURIComponent(id),{method:'DELETE',headers:headers()});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data?.error||'تعذر حذف الملف الأصلي.');
}
