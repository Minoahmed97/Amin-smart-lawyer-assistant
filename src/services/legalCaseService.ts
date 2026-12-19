import { LegalCaseContext } from '../types.ts';
import { getSessionToken } from './authService.ts';

export interface LegalCaseRecord { case_id:string; case_data:LegalCaseContext; created_at?:string; updated_at?:string; }
async function request(path:string,init:RequestInit={}){
 const token=getSessionToken();if(!token)throw new Error('جلسة الحساب غير متاحة؛ يرجى تسجيل الدخول من جديد.');
 const headers=new Headers(init.headers||{});headers.set('Authorization',`Bearer ${token}`);if(init.body)headers.set('Content-Type','application/json');
 const response=await fetch(path,{...init,headers});const data=await response.json().catch(()=>({}));
 if(!response.ok)throw new Error(data?.error||'تعذر الاتصال بقاعدة Neon لملفات القضايا.');return data;
}
export async function listLegalCases(_userId:string):Promise<{cases:LegalCaseRecord[];cloudAvailable:boolean}>{
 try{const data=await request('/api/cases');const cases=Array.isArray(data?.cases)?data.cases as LegalCaseRecord[]:[];return{cases,cloudAvailable:true};}
 catch(error){console.warn('Neon case list unavailable:',error);return{cases:[],cloudAvailable:false};}
}
export async function saveLegalCase(_userId:string,context:LegalCaseContext):Promise<{cases:LegalCaseRecord[];cloudSaved:boolean}>{
 try{await request('/api/cases',{method:'POST',body:JSON.stringify({caseId:context.caseId,caseData:context})});const result=await listLegalCases('primary');return{cases:result.cases,cloudSaved:result.cloudAvailable};}
 catch(error){console.warn('Neon case save failed:',error);return{cases:[],cloudSaved:false};}
}
export async function deleteLegalCase(_userId:string,caseId:string):Promise<{cases:LegalCaseRecord[];cloudDeleted:boolean}>{
 try{await request(`/api/cases?caseId=${encodeURIComponent(caseId)}`,{method:'DELETE'});const result=await listLegalCases('primary');return{cases:result.cases,cloudDeleted:result.cloudAvailable};}
 catch(error){console.warn('Neon case delete failed:',error);return{cases:[],cloudDeleted:false};}
}
export function getLocalLegalCases(_userId:string):LegalCaseRecord[]{return[];}
