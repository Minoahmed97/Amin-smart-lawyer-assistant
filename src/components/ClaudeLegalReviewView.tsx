import React,{useEffect,useMemo,useState} from 'react';
import type {LegalCaseContext} from '../types.ts';
import {getClaudeManualDraft,prepareClaudeManualReview,restoreClaudeManualReview,saveClaudeManualDraft,type ClaudeManualPayload} from '../services/claudeReviewService.ts';
type Props={userId:string;caseContext?:LegalCaseContext;initialDraftText?:string};
const defaults:ClaudeManualPayload={documentType:'',court:'',caseNumber:'',clientName:'',clientRole:'',opponentName:'',clientAddress:'',clientPhone:'',nationalId:'',email:'',facts:'',defenses:'',requests:'',legalSources:'',instructions:'',documentText:''};
const sessionKey=(user:string)=>'amin_claude_manual_session_'+String(user||'default').replace(/[^a-zA-Z0-9_-]/g,'_');
const loadSession=(user:string):any=>{try{return JSON.parse(localStorage.getItem(sessionKey(user))||'{}')}catch{return {}}};
const section=(s:string,n:string)=>s.match(new RegExp('\\[\\[AMIN_'+n+'\\]\\]([\\s\\S]*?)\\[\\[/AMIN_'+n+'\\]\\]'))?.[1]?.trim()||'';
export const ClaudeLegalReviewView:React.FC<Props>=({userId,caseContext,initialDraftText=''})=>{
 const latest=useMemo(()=>(caseContext?.results||[]).filter(x=>x.kind==='drafting'&&x.content?.trim()).sort((a,b)=>String(b.updatedAt||b.createdAt).localeCompare(String(a.updatedAt||a.createdAt)))[0]?.content||'', [caseContext?.results]);
 const [form,setForm]=useState<ClaudeManualPayload>(()=>({...defaults,...getClaudeManualDraft(userId)}));
 const [reviewId,setReviewId]=useState(()=>loadSession(userId).reviewId||''),[prompt,setPrompt]=useState(()=>loadSession(userId).prompt||''),[privacy,setPrivacy]=useState<any>(()=>loadSession(userId).privacy||null),[response,setResponse]=useState(()=>loadSession(userId).response||''),[result,setResult]=useState(()=>loadSession(userId).result||''),[message,setMessage]=useState('');
 useEffect(()=>{if(initialDraftText||latest)setForm(x=>({...x,documentText:initialDraftText||latest}))},[initialDraftText,latest]);
 useEffect(()=>{if(caseContext)setForm(x=>({...x,documentType:x.documentType||caseContext.selectedDocumentType||'',court:x.court||caseContext.court||'',caseNumber:x.caseNumber||caseContext.caseNumber||'',clientName:x.clientName||caseContext.clientName||'',clientRole:x.clientRole||caseContext.clientRole||'',opponentName:x.opponentName||caseContext.opponentName||'',defenses:x.defenses||caseContext.defenses||'',requests:x.requests||caseContext.requests||''}))},[caseContext?.caseId]);
 useEffect(()=>saveClaudeManualDraft(userId,form),[userId,form]);
 useEffect(()=>{try{localStorage.setItem(sessionKey(userId),JSON.stringify({reviewId,prompt,privacy,response,result}))}catch{}},[userId,reviewId,prompt,privacy,response,result]);
 const set=(k:keyof ClaudeManualPayload,v:string)=>setForm(x=>({...x,[k]:v}));
 const input=(k:keyof ClaudeManualPayload,label:string)=><label className="block text-xs font-bold text-amber-200">{label}<input className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-950 p-2.5 text-sm text-white" value={form[k]} onChange={e=>set(k,e.target.value)}/></label>;
 const area=(k:keyof ClaudeManualPayload,label:string,rows=4)=><label className="block text-xs font-bold text-amber-200">{label}<textarea rows={rows} className="mt-1 w-full rounded-lg border border-slate-600 bg-slate-950 p-2.5 text-sm leading-6 text-white" value={form[k]} onChange={e=>set(k,e.target.value)}/></label>;
 const prepare=()=>{if(!form.documentText.trim()){setMessage('أدخل نص المستند أولاً.');return}const x=prepareClaudeManualReview(form,userId);setReviewId(x.reviewId);setPrompt(x.prompt);setPrivacy(x);setResult('');setMessage('')};
 const copy=async()=>{try{await navigator.clipboard.writeText(prompt);setMessage('تم نسخ الطلب المحجوب. افتح Claude والصقه وأرسله بنفسك.')}catch{setMessage('تعذر النسخ التلقائي؛ انسخ النص من مربع المعاينة.')}}
 const restore=()=>{if(!reviewId||!response.trim()){setMessage('جهز الطلب أولاً ثم الصق رد Claude.');return}setResult(restoreClaudeManualReview(userId,reviewId,response));setMessage('تمت استعادة البيانات المحجوبة محليًا.')};
 const report=section(result,'REVIEW_REPORT');
 const changes=section(result,'CHANGELOG');
 const revised=section(result,'REVISED_DOCUMENT');
 const panel='rounded-xl border border-white/10 bg-slate-900/80 p-4 space-y-3';
 return (
  <div dir="rtl" className="mx-auto max-w-7xl space-y-4 px-3 pb-8">
   <header className={panel}>
    <h2 className="text-xl font-black text-white">المراجعة القانونية الشاملة عبر موقع Claude</h2>
    <p className="text-sm leading-7 text-slate-300">أمين يجهز الطلب ويحجب البيانات الممكن اكتشافها محليًا. انسخ الطلب وافتح موقع Claude وأرسله بنفسك، ثم الصق الرد هنا لاستعادة البيانات وعرض التقرير والتعديلات والنسخة المنقحة.</p>
    <p className="rounded-lg border border-amber-500/30 bg-amber-950/30 p-3 text-xs leading-6 text-amber-100">لا يوجد Claude API أو مفتاح API أو إرسال/استقبال تلقائي. الحجب ليس كاملًا وقد لا يكتشف الأسماء داخل النص الحر. خريطة الاستعادة محلية وغير مشفرة.</p>
   </header>
   <div className="grid gap-4 lg:grid-cols-2">
    <section className={panel}>
     <h3 className="font-bold text-amber-300">بيانات القضية</h3>
     <div className="grid gap-3 sm:grid-cols-2">
      {input('documentType','نوع المستند')}
      {input('court','المحكمة')}
      {input('caseNumber','رقم القضية')}
      {input('clientName','اسم الموكل')}
      {input('clientRole','صفة الموكل')}
      {input('opponentName','اسم الخصم')}
      {input('clientAddress','العنوان')}
      {input('clientPhone','الهاتف')}
      {input('nationalId','الرقم القومي')}
      {input('email','البريد الإلكتروني')}
     </div>
     {area('facts','الوقائع الإضافية')}
     {area('defenses','الدفوع')}
     {area('requests','الطلبات')}
    </section>
    <section className={panel}>
     <h3 className="font-bold text-amber-300">المستند والمراجع</h3>
     {area('documentText','نص المستند المراد مراجعته *',18)}
     {area('legalSources','نصوص المواد والأحكام ومصادرها',5)}
     {area('instructions','تعليمات خاصة',3)}
     <button onClick={prepare} className="w-full rounded-lg bg-violet-700 p-3 font-bold text-white">تجهيز الطلب وحجب البيانات</button>
     {message ? <p className="text-xs leading-6 text-amber-200">{message}</p> : null}
    </section>
   </div>
   {prompt && privacy ? (
    <section className={panel}>
     <h3 className="font-bold text-emerald-300">الطلب جاهز للإرسال اليدوي</h3>
     <p className="text-sm text-slate-200">{privacy.status==='masked' ? 'تم حجب بعض البيانات المحددة محليًا.' : privacy.status==='none' ? 'لم يتم اكتشاف بيانات قابلة للحجب.' : 'تعذر حفظ خريطة الحجب؛ الطلب سيحتوي على البيانات الأصلية.'}</p>
     <div className="grid grid-cols-3 gap-2 text-xs">
      <div className="rounded bg-black/30 p-2">المحجوب: {privacy.total}</div>
      <div className="rounded bg-black/30 p-2">الأحرف: {privacy.chars.toLocaleString('en-US')}</div>
      <div className="rounded bg-black/30 p-2">الحجم: {(privacy.bytes/1024).toFixed(2)} KB</div>
     </div>
     <div>{Object.entries(privacy.counts).map(([k,v]) => <span key={k} className="ml-2 inline-block rounded bg-black/30 px-2 py-1 text-xs">{k}: {v}</span>)}</div>
     <div className="flex flex-wrap gap-2">
      <button onClick={copy} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold text-white">نسخ الطلب المحجوب</button>
      <a href="https://claude.ai/" className="rounded-lg bg-violet-800 px-4 py-2 text-sm font-bold text-white">فتح موقع Claude</a>
     </div>
     <textarea readOnly rows={10} value={prompt} className="w-full rounded-lg bg-slate-950 p-3 text-xs leading-6 text-white" />
    </section>
   ) : null}
   <section className={panel}>
    <h3 className="font-bold text-amber-300">إعادة رد Claude إلى أمين</h3>
    <p className="text-xs leading-6 text-slate-400">انسخ رد Claude كاملًا والصقه هنا، مع استخدام رد الطلب الحالي نفسه.</p>
    <textarea rows={10} value={response} onChange={e => setResponse(e.target.value)} className="w-full rounded-lg bg-slate-950 p-3 text-sm leading-6 text-white" placeholder="الصق رد Claude هنا" />
    <button disabled={!reviewId || !response.trim()} onClick={restore} className="rounded-lg bg-amber-700 px-4 py-3 text-sm font-bold text-white disabled:opacity-40">استعادة البيانات وعرض النتيجة</button>
   </section>
   {result ? (
    <section className={panel}>
     <h3 className="font-bold text-emerald-300">نتيجة المراجعة بعد استعادة البيانات</h3>
     {report ? <details open><summary className="cursor-pointer font-bold text-amber-200">تقرير المراجعة</summary><div className="whitespace-pre-wrap py-3 text-sm leading-7 text-white">{report}</div></details> : null}
     {changes ? <details open><summary className="cursor-pointer font-bold text-sky-200">سجل التعديلات وأسبابها</summary><div className="whitespace-pre-wrap py-3 text-sm leading-7 text-white">{changes}</div></details> : null}
     {revised ? (
      <details open>
       <summary className="cursor-pointer font-bold text-emerald-200">النسخة المنقحة</summary>
       <div className="whitespace-pre-wrap py-3 text-sm leading-7 text-white">{revised}</div>
       <button onClick={() => set('documentText',revised)} className="rounded-lg bg-emerald-800 px-3 py-2 text-xs font-bold text-white">نقل النسخة المنقحة إلى حقل المستند</button>
      </details>
     ) : null}
     <p className="text-xs text-slate-400">المراجعة أداة مساعدة ولا تغني عن اعتماد المحامي للنص والمراجع.</p>
    </section>
   ) : null}
  </div>
 );
};
