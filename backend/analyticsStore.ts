import { getNeonSql, getPrimaryOwnerId } from './neon.ts';

export async function recordHeartbeat(deviceId:string,role='lawyer',isLawyer=true){
  if(!deviceId)return;
  try{const sql=getNeonSql();const ownerId=await getPrimaryOwnerId();await sql`INSERT INTO app_audit_events(owner_id,event_type,actor,details) VALUES(${ownerId},'heartbeat','owner',${JSON.stringify({role,isLawyer})}::jsonb)`;}catch(error){console.warn('Neon heartbeat write skipped:',error);}
}
export async function recordEvent(type:'register'|'use'|'subscribe',deviceId:string,role='lawyer',metadata?:any){
  const sql=getNeonSql();const ownerId=await getPrimaryOwnerId();
  await sql`INSERT INTO app_audit_events(owner_id,event_type,actor,details) VALUES(${ownerId},${type},'owner',${JSON.stringify({devicePresent:Boolean(deviceId),role,metadata:metadata&&typeof metadata==='object'?metadata:{}})}::jsonb)`;
}
export function incrementOperationCount(_deviceId?:string){}
export async function getAnalyticsSummary(){
  const sql=getNeonSql();const ownerId=await getPrimaryOwnerId();
  const [jobs,active,all] = await Promise.all([
    sql`SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE status='completed')::int AS completed,COUNT(*) FILTER(WHERE status='failed')::int AS failed,COUNT(*) FILTER(WHERE created_at>=now()-interval '24 hours')::int AS last24h FROM app_ai_generation_jobs WHERE owner_id=${ownerId}`,
    sql`SELECT COUNT(*)::int AS active FROM app_audit_events WHERE owner_id=${ownerId} AND event_type='heartbeat' AND created_at>=now()-interval '2 minutes'`,
    sql`SELECT COUNT(*)::int AS reviews FROM app_community_reviews WHERE owner_id=${ownerId}`
  ]);
  const j=(jobs as any[])[0]||{},a=(active as any[])[0]||{},r=(all as any[])[0]||{};
  const total=Number(j.total||0);
  return{activeNow:Number(a.active||0)>0?1:0,totalRegistered:1,totalUsed:total>0?1:0,totalSubscribed:0,totalOperations:total,lawyersCount:1,clientsCount:0,activeSessionsCount:1,completedJobs:Number(j.completed||0),failedJobs:Number(j.failed||0),jobsLast24Hours:Number(j.last24h||0),communityReviews:Number(r.reviews||0)};
}
export default async function handler(_req:any,res:any){try{return res.status(200).json({ok:true,analytics:await getAnalyticsSummary()});}catch(error:any){return res.status(503).json({ok:false,error:error?.message||'تعذر قراءة الإحصائيات من Neon.'});}}
