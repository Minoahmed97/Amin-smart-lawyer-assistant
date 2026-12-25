export type ClaudeManualPayload = Record<string,string>;
type Entry={token:string;original:string};
const mapKey=(user:string,id:string)=>`amin_claude_manual_map_${String(user||'default').replace(/[^a-zA-Z0-9_-]/g,'_')}_${id}`;
const draftKey=(user:string)=>`amin_claude_manual_draft_${String(user||'default').replace(/[^a-zA-Z0-9_-]/g,'_')}`;
export const getClaudeManualDraft=(user:string):Partial<ClaudeManualPayload>=>{try{return JSON.parse(localStorage.getItem(draftKey(user))||'{}')}catch{return {}}};
export const saveClaudeManualDraft=(user:string,payload:ClaudeManualPayload)=>{try{localStorage.setItem(draftKey(user),JSON.stringify(payload))}catch{}};
export function prepareClaudeManualReview(payload:ClaudeManualPayload,user:string){
 const id=`review-${Date.now()}-${Math.random().toString(36).slice(2,8)}`, candidates:Array<{original:string;kind:string}>=[];
 const add=(v:string,kind:string)=>{v=String(v||'').trim();if(v.length>=3&&!candidates.some(x=>x.original===v))candidates.push({original:v,kind})};
 const fieldKinds:Record<string,string>={clientName:'PARTY',opponentName:'PARTY',nationalId:'NATIONAL_ID',clientPhone:'PHONE',clientAddress:'ADDRESS',caseNumber:'CASE_NUMBER',email:'EMAIL'};
 Object.entries(payload).forEach(([k,v])=>{if(fieldKinds[k])add(v,fieldKinds[k])});
 const all=Object.values(payload).join('\n');
 const patterns:Array<[RegExp,string]>=[[/([0-9٠-٩۰-۹]{14})/gu,'NATIONAL_ID'],[/((?:01|٠١|۰۱)[0125٠١٢٥۰۱۲۵][0-9٠-٩۰-۹]{8})/gu,'PHONE'],[/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'EMAIL']];
 patterns.forEach(([re,k])=>{for(const m of all.matchAll(re))add(m[0],k)});
 const counts:Record<string,number>={};
 const entries:Entry[]=candidates.sort((a,b)=>b.original.length-a.original.length).map(x=>{counts[x.kind]=(counts[x.kind]||0)+1;return{original:x.original,token:`[CLAUDE_${x.kind}_${String(counts[x.kind]).padStart(2,'0')}]`}});
 const replace=(v:string)=>entries.reduce((s,e)=>s.split(e.original).join(e.token),v);
 const masked=Object.fromEntries(Object.entries(payload).map(([k,v])=>[k,replace(v)]));
 let status:'masked'|'none'|'unavailable'=entries.length?'masked':'none';
 try{localStorage.setItem(mapKey(user,id),JSON.stringify(entries));if(localStorage.getItem(mapKey(user,id))===null)throw Error()}catch{status='unavailable'}
 const data=status==='unavailable'?payload:masked;
 const labels=[['documentType','نوع المستند'],['court','المحكمة'],['caseNumber','رقم القضية'],['clientName','اسم الموكل'],['clientRole','صفة الموكل'],['opponentName','اسم الخصم'],['clientAddress','العنوان'],['clientPhone','الهاتف'],['nationalId','الرقم القومي'],['email','البريد الإلكتروني'],['facts','الوقائع'],['defenses','الدفوع'],['requests','الطلبات'],['legalSources','المراجع القانونية المقدمة'],['instructions','تعليمات المحامي'],['documentText','نص المستند']];
 const sections=labels.map(([k,label])=>`### ${label}\n${data[k]||'غير مقدم'}`).join('\n\n');
 const prompt=`أنت مراجع قانوني متخصص في القانون المصري. راجع المستند مراجعة شاملة: الوقائع وتسلسلها، الأطراف وصفاتهم، التكييف، الدفوع، الطلبات، الاستدلال، المخاطر الإجرائية والموضوعية، والشكل واللغة.\n\nقواعد إلزامية: لا تختلق وقائع أو أسماء أو تواريخ أو أدلة أو مواد أو أحكامًا أو أرقام طعون. لا تغير الوقائع أو الطلبات. لا تضف دفعًا أو طلبًا جوهريًا من عندك. أي مرجع لا يرد معه نص مصدر واسمه ومقتطفه يصنف غير متحقق منه ولا يضاف للنسخة المنقحة. المطابقة لنص مرفق لا تثبت أصالة المصدر أو سريانه الحالي. لا تدعِ بحثًا خارجيًا لم تقم به. اذكر النواقص بدل التخمين، ولا تعرض سلسلة التفكير الداخلية.\n\nأخرج بالعلامات التالية حرفيًا:\n[[AMIN_REVIEW_REPORT]] تقرير شامل لكل المحاور وسجل التحقق من المراجع مع اسم المصدر ومقتطف الإثبات وحالة التحقق. [[/AMIN_REVIEW_REPORT]]\n[[AMIN_CHANGELOG]] كل تعديل وموضعه وقبل/بعد وسببه ونوعه، مع بيان أي حذف أو إضافة. [[/AMIN_CHANGELOG]]\n[[AMIN_REVISED_DOCUMENT]] النص الكامل المنقح دون أي مرجع غير متحقق منه أو تغيير جوهري غير معتمد. إذا تعذرت مراجعة آمنة فأعد النص كما هو. [[/AMIN_REVISED_DOCUMENT]]\n\nمدخلات المحامي:\n${sections}\n\nحافظ على رموز [CLAUDE_...] حرفيًا؛ سيستعيدها أمين محليًا بعد إعادة الرد.`;
 const chars=prompt.length,bytes=new TextEncoder().encode(prompt).length;
 return {reviewId:id,prompt,status,counts:status==='unavailable'?{}:counts,total:status==='unavailable'?0:entries.length,chars,bytes};
}
export function restoreClaudeManualReview(user:string,id:string,response:string){
 let entries:Entry[]=[];try{entries=JSON.parse(localStorage.getItem(mapKey(user,id))||'[]')}catch{}
 const result=entries.reduce((s,e)=>s.split(e.token).join(e.original),response);
 try{localStorage.setItem(`amin_claude_manual_result_${id}`,result)}catch{}
 return result;
}