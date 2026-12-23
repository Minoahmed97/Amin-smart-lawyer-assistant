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
const LEGACY_DB='amin-legal-vault-original-files';
const LEGACY_STORE='originalFiles';
async function readLegacyOriginalFiles(userId:string):Promise<any[]>{
 if(typeof indexedDB==='undefined')return [];
 return new Promise((resolve,reject)=>{
  const request=indexedDB.open(LEGACY_DB,1);
  request.onerror=()=>reject(request.error);
  request.onsuccess=()=>{const db=request.result;if(!db.objectStoreNames.contains(LEGACY_STORE)){db.close();resolve([]);return;}
   const tx=db.transaction(LEGACY_STORE,'readonly');const getAll=tx.objectStore(LEGACY_STORE).index('userId').getAll(userId);
   getAll.onsuccess=()=>{resolve(getAll.result||[]);db.close();};getAll.onerror=()=>{reject(getAll.error);db.close();};
  };
 });
}
async function removeLegacyOriginalFile(id:string):Promise<void>{
 if(typeof indexedDB==='undefined')return;
 await new Promise<void>((resolve,reject)=>{const request=indexedDB.open(LEGACY_DB,1);request.onsuccess=()=>{const db=request.result;if(!db.objectStoreNames.contains(LEGACY_STORE)){db.close();resolve();return;}const tx=db.transaction(LEGACY_STORE,'readwrite');tx.objectStore(LEGACY_STORE).delete(id);tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>{db.close();reject(tx.error);};};request.onerror=()=>reject(request.error);});
}
async function migrateLegacyOriginalFiles(userId:string):Promise<void>{
 const records=await readLegacyOriginalFiles(userId);
 for(const record of records){
  if(!record?.blob||!record.id||!record.fileName)continue;
  const classified={category:String(record.category||'غير مصنف'),courtType:String(record.courtType||'غير مصنف'),workType:String(record.workType||'مستند عام')};
  const pathname='vault/'+record.id+'/'+String(record.fileName).replace(/[^a-zA-Z0-9._-]/g,'_').slice(-120);
  const blob=await upload(pathname,record.blob,{access:'private',handleUploadUrl:'/api/blob-upload',headers:headers(),contentType:record.mimeType||'application/octet-stream',multipart:true,clientPayload:JSON.stringify({...classified,fileName:record.fileName,fileSize:Number(record.size||record.blob.size||0)})});
  const response=await fetch('/api/legal-vault-files',{method:'POST',headers:{...headers(),'Content-Type':'application/json'},body:JSON.stringify({id:record.id,pathname:blob.pathname,blobUrl:blob.url,fileName:record.fileName,mimeType:record.mimeType||'application/octet-stream',size:Number(record.size||record.blob.size||0),createdAt:record.createdAt,...classified})});
  if(!response.ok)throw new Error('تعذر ترحيل أحد الملفات الأصلية إلى التخزين المركزي.');
  await removeLegacyOriginalFile(record.id);
 }
}
export async function getLegalVaultOriginalFiles(_userId:string):Promise<LegalVaultOriginalFile[]>{
 try{await migrateLegacyOriginalFiles(_userId);}catch(error){console.warn('Legacy legal vault file migration deferred:',error);}
 const response=await fetch('/api/legal-vault-files',{headers:headers(),cache:'no-store'});const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data?.error||'تعذر استرجاع الملفات الأصلية من Neon.');
 return (Array.isArray(data.files)?data.files:[]).map((row:any)=>({...row,blob:new Blob([])}));
}
export async function downloadLegalVaultOriginalFileBlob(id:string,_userId:string):Promise<Blob>{
 const response=await fetch('/api/legal-vault-files?id='+encodeURIComponent(id)+'&download=1',{headers:headers(),cache:'no-store'});
 if(!response.ok)throw new Error('تعذر استرجاع ملف Word الأصلي المرتبط بنموذج الخزنة.');
 const rawName=response.headers.get('x-file-name')||'document';
 const name=decodeURIComponent(rawName);
 if(!/\.docx$/i.test(name))throw new Error('الملف الأصلي المرتبط بالنموذج ليس ملف Word بصيغة DOCX.');
 const blob=await response.blob();
 if(!blob.size)throw new Error('ملف Word الأصلي فارغ أو تعذر تنزيله.');
 return new Blob([blob],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'});
}

export async function downloadLegalVaultOriginalFile(id:string,_userId:string):Promise<void>{
 const response=await fetch('/api/legal-vault-files?id='+encodeURIComponent(id)+'&download=1',{headers:headers(),cache:'no-store'});
 if(!response.ok)throw new Error('تعذر تنزيل الملف الأصلي من Vercel Blob.');
 const blob=await response.blob();const rawName=response.headers.get('x-file-name')||'document';const name=decodeURIComponent(rawName);const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export async function deleteLegalVaultOriginalFile(id:string,_userId:string):Promise<void>{
 const response=await fetch('/api/legal-vault-files?id='+encodeURIComponent(id),{method:'DELETE',headers:headers()});const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data?.error||'تعذر حذف الملف الأصلي.');
}
