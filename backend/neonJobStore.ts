import { getNeonSql, getPrimaryOwnerId, encryptSecret, decryptSecret } from './neon.ts';

type Row = Record<string, any>;
const JOBS='app_ai_generation_jobs';
const PUSH='app_push_subscriptions';
const columns: Record<string,string> = { id:'id', user_id:'owner_id', owner_id:'owner_id', task_type:'task_type', status:'status', created_at:'created_at', updated_at:'updated_at', completed_at:'completed_at', payload:'payload_encrypted', partial_result:'partial_result', result:'result', error:'error', endpoint:'endpoint', subscription:'subscription', progress:'progress', stage:'stage', attempts:'attempts', max_attempts:'max_attempts', available_at:'available_at', lease_token:'lease_token', lease_expires_at:'lease_expires_at', queue_message_id:'queue_message_id', idempotency_key:'idempotency_key', metadata:'metadata' };
function parseFilter(raw:string, params:any[]):string {
 const [key, ...rest]=raw.split('='); const value=rest.join('=');
 const col=columns[key]; if(!col) throw new Error('عمود استعلام غير مدعوم في مخزن Neon.');
 if(value.startsWith('eq.')){params.push(decodeURIComponent(value.slice(3)));return `${col} = $ ${params.length}`.replace('$ ','$');}
 if(value.startsWith('neq.')){params.push(decodeURIComponent(value.slice(4)));return `${col} <> $${params.length}`;}
 if(value.startsWith('lt.')){params.push(decodeURIComponent(value.slice(3)));return `${col} < $${params.length}`;}
 if(value.startsWith('in.(')&&value.endsWith(')')){const vals=value.slice(4,-1).split(',').map(x=>x.trim());params.push(vals);return `${col} = ANY($${params.length})`;}
 if(value.startsWith('not.in.(')&&value.endsWith(')')){const vals=value.slice(8,-1).split(',').map(x=>x.trim());params.push(vals);return `NOT (${col} = ANY($${params.length}))`;}
 throw new Error('عامل تصفية غير مدعوم في مخزن Neon.');
}
function outputRow(row:Row){const out={...row,user_id:row.owner_id};if(typeof row.payload_encrypted==='string'){try{out.payload=JSON.parse(decryptSecret(row.payload_encrypted));}catch{out.payload={};}}delete out.payload_encrypted;delete out.owner_id;return out;}
function response(status:number,data:any){return {ok:status>=200&&status<300,status,json:async()=>data,text:async()=>JSON.stringify(data)} as any;}
export async function neonJobStore(path:string,init:RequestInit={}):Promise<any>{
 const sql=getNeonSql(); const ownerId=await getPrimaryOwnerId(); const [table,query='']=path.split('?'); const params=new URLSearchParams(query);
 const isPush=table===PUSH; if(!isPush&&table!==JOBS) return response(404,{error:'unknown table'});
 const where:string[]=[]; const values:any[]=[];
 for(const [key,value] of params.entries()){if(key==='select'||key==='limit'||key==='on_conflict')continue;where.push(parseFilter(`${key}=${value}`,values));}
 if(!where.some(x=>x.includes('owner_id'))) {values.push(ownerId);where.push(`owner_id = $${values.length}`);}
 const whereSql=where.length?' WHERE '+where.join(' AND '):'';
 const method=String(init.method||'GET').toUpperCase();
 try {
  if(method==='GET'){
   const select=(params.get('select')||'*').split(',').map(x=>x.trim()).filter(x=>columns[x]||x==='*');
   const cols=isPush?'id,owner_id,endpoint,subscription,created_at,updated_at': 'id,owner_id,task_type,status,payload_encrypted,partial_result,result,error,created_at,updated_at,completed_at,progress,stage';
   const limit=Number(params.get('limit')||100); values.push(Math.min(500,Math.max(1,limit)));
   const rows=await (sql as any).query(`SELECT ${isPush?cols:cols} FROM ${isPush?PUSH:JOBS}${whereSql} ORDER BY created_at DESC LIMIT $${values.length}`,values);
   return response(200,(rows as Row[]).map(r=>isPush?{...r,user_id:r.owner_id}:outputRow(r)));
  }
  if(method==='POST'){
   const body=typeof init.body==='string'?JSON.parse(init.body):{};
   if(isPush){
    const rows=await (sql as any).query(`INSERT INTO ${PUSH}(owner_id,endpoint,subscription,updated_at) VALUES($1,$2,$3::jsonb,now()) ON CONFLICT(endpoint) DO UPDATE SET subscription=EXCLUDED.subscription,updated_at=now() RETURNING id`,[ownerId,body.endpoint,JSON.stringify(body.subscription)]);
    return response(201,rows);
   }
   const encrypted=encryptSecret(JSON.stringify(body.payload||{}));
   const rows=await (sql as any).query(`INSERT INTO ${JOBS}(id,owner_id,task_type,payload_encrypted,status,partial_result,result,error,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now(),now()) RETURNING id,status`,[body.id,ownerId,body.task_type,encrypted,body.status||'queued',body.partial_result||'',body.result||'',body.error||null]);
   return response(201,rows);
  }
  if(method==='PATCH'){
   const body=typeof init.body==='string'?JSON.parse(init.body):{};
   const sets:string[]=[]; const vals=[...values];
   for(const [key,value] of Object.entries(body)){
    const col=columns[key]; if(!col||col==='owner_id'||key==='updated_at')continue;
    vals.push(key==='payload'?encryptSecret(JSON.stringify(value)):key==='subscription'?JSON.stringify(value):value);
    sets.push(`${col} = $${vals.length}${key==='subscription'?'::jsonb':''}`);
   }
   if(!sets.length)return response(200,[]);
   sets.push('updated_at=now()');
   const rows=await (sql as any).query(`UPDATE ${isPush?PUSH:JOBS} SET ${sets.join(',')}${whereSql} RETURNING *`,vals);
   return response(200,(rows as Row[]).map(r=>isPush?{...r,user_id:r.owner_id}:outputRow(r)));
  }
  if(method==='DELETE'){
   const rows=await (sql as any).query(`DELETE FROM ${isPush?PUSH:JOBS}${whereSql} RETURNING id`,values);
   return response(200,rows);
  }
  return response(405,{error:'method not allowed'});
 } catch(error:any){return response(500,{error:error?.message||'Neon storage error'});}
}
