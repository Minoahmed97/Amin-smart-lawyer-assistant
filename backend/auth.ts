import crypto from 'node:crypto';
import { rateLimit, getClientIp } from './security.ts';
import { getNeonSql, getPrimaryOwnerId } from './neon.ts';

function getLoginUsername():string{
  const value=String(process.env.APP_LOGIN_USERNAME||'').trim().toLowerCase();
  if(!value)throw Object.assign(new Error('APP_LOGIN_USERNAME غير مضبوط في متغيرات Vercel.'),{statusCode:503});
  return value;
}
function getLoginPassword():string{
  const value=String(process.env.APP_LOGIN_PASSWORD||'');
  if(value.length<8)throw Object.assign(new Error('APP_LOGIN_PASSWORD غير مضبوط أو أقصر من 8 أحرف في Vercel.'),{statusCode:503});
  return value;
}
function sessionSecret():string{
  const secret=String(process.env.APP_ENCRYPTION_KEY||'').trim();
  if(secret.length<32)throw Object.assign(new Error('APP_ENCRYPTION_KEY غير مضبوط أو أقصر من 32 حرفاً في Vercel.'),{statusCode:503});
  return secret;
}
function constantTimeEqual(a:string,b:string):boolean{
  const ah=crypto.createHash('sha256').update(a).digest();
  const bh=crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ah,bh)&&Buffer.byteLength(a)===Buffer.byteLength(b);
}
export function createSession(userId:string,username:string,ttlMs=30*60*1000){
  const payload=Buffer.from(JSON.stringify({userId,username,exp:Date.now()+ttlMs})).toString('base64url');
  const signature=crypto.createHmac('sha256',sessionSecret()).update(payload).digest('base64url');
  return payload+'.'+signature;
}
export function readSession(token:string|undefined){
  if(!token)return null;
  const [payload,signature]=token.split('.');
  if(!payload||!signature)return null;
  const expected=crypto.createHmac('sha256',sessionSecret()).update(payload).digest('base64url');
  if(signature.length!==expected.length||!crypto.timingSafeEqual(Buffer.from(signature),Buffer.from(expected)))return null;
  try{const parsed=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));if(!parsed.userId||!parsed.username||!parsed.exp||Date.now()>parsed.exp)return null;return parsed as {userId:string;username:string;exp:number};}catch{return null;}
}
function getBearer(req:any){const value=String(req?.headers?.authorization||'');return value.startsWith('Bearer ')?value.slice(7).trim():'';}
export function requireSession(req:any){
  const session=readSession(getBearer(req));
  if(!session){const error:any=new Error('انتهت جلسة الحساب. يرجى تسجيل الدخول من جديد.');error.statusCode=401;throw error;}
  return session;
}
export async function requireActiveSession(req:any){
  const session=requireSession(req);const ownerId=await getPrimaryOwnerId();
  if(session.userId!==ownerId){const error:any=new Error('الجلسة غير مرتبطة بسجل المالك الأساسي في Neon. يرجى تسجيل الدخول من جديد.');error.statusCode=401;throw error;}
  const sql=getNeonSql();
  const rows=await sql`SELECT username FROM public.app_login_credentials WHERE owner_id=${ownerId} AND is_enabled=true LIMIT 1`;
  const storedUsername=String((rows as any[])[0]?.username||'');
  const usernameMatches=storedUsername
    ? session.username.toLowerCase()===storedUsername
    : session.username.toLowerCase()===getLoginUsername();
  // Internal queue workers use a server-signed background-worker session. The HMAC and ownerId checks above authenticate it; do not compare its service identity to the human account username.
  if(session.username!=='background-worker'&&!usernameMatches){const error:any=new Error('بيانات الجلسة لا تطابق حساب Neon الحالي. يرجى تسجيل الدخول من جديد.');error.statusCode=401;throw error;}
  return{session,user:{id:ownerId,username:storedUsername||session.username,display_name:process.env.APP_LOGIN_DISPLAY_NAME||storedUsername||session.username,role:'lawyer',account_status:'active'}};
}
export function createAdminSession(){if(!String(process.env.PLATFORM_ADMIN_PIN||'').trim())throw Object.assign(new Error('PLATFORM_ADMIN_PIN غير مضبوط على Vercel.'),{statusCode:503});return createSession('admin','admin',30*60*1000);}
export function requireAdmin(req:any){
  if(!String(process.env.PLATFORM_ADMIN_PIN||'').trim())throw Object.assign(new Error('PLATFORM_ADMIN_PIN غير مضبوط على Vercel.'),{statusCode:503});
  const session=readSession(String(req?.headers?.['x-admin-session']||''));if(!session||session.userId!=='admin'||session.username!=='admin'){const error:any=new Error('غير مصرح بإجراء الإدارة.');error.statusCode=403;throw error;}
}
export async function loginAdmin(pin:string,req?:any){
  const configured=String(process.env.PLATFORM_ADMIN_PIN||'').trim();if(!configured)throw Object.assign(new Error('PLATFORM_ADMIN_PIN غير مضبوط على Vercel.'),{statusCode:503});
  const valid=constantTimeEqual(typeof pin==='string'?pin.trim():'',configured);
  if(req)rateLimit(req,'admin-login',8,15*60*1000,{failure:!valid});
  if(!valid)throw Object.assign(new Error('رمز المرور الإداري غير صحيح.'),{statusCode:401});
  return{token:createAdminSession()};
}
async function deriveLoginPassword(password:string,salt:string){
  return await new Promise<Buffer>((resolve,reject)=>{
    crypto.scrypt(password,Buffer.from(salt,'hex'),64,{N:32768,r:8,p:1,maxmem:128*1024*1024},(error,derived)=>{
      if(error)reject(error);else resolve(derived as Buffer);
    });
  });
}
function safeHexEqual(a:string,b:string){
  if(!/^[a-f0-9]{128}$/i.test(a)||!/^[a-f0-9]{128}$/i.test(b))return false;
  return crypto.timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
}
export async function bootstrapAccountCredentials(pin:string,username:string,password:string,req?:any){
  const configuredPin=String(process.env.PLATFORM_ADMIN_PIN||'').trim();
  if(!configuredPin)throw Object.assign(new Error('PLATFORM_ADMIN_PIN غير مضبوط على Vercel.'),{statusCode:503});
  const validPin=constantTimeEqual(typeof pin==='string'?pin.trim():'',configuredPin);
  if(req)rateLimit(req,'login-bootstrap',5,15*60*1000,{failure:!validPin});
  if(!validPin)throw Object.assign(new Error('رمز إدارة المنصة غير صحيح.'),{statusCode:401});
  const cleanUsername=String(username||'').trim().toLowerCase();
  const cleanPassword=String(password||'');
  if(!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(cleanUsername))throw Object.assign(new Error('اسم المستخدم يجب أن يتكون من 3 إلى 64 حرفاً إنجليزياً أو رقماً، ويمكن استخدام النقطة والشرطة.'),{statusCode:400});
  if(cleanPassword.length<8||cleanPassword.length>256)throw Object.assign(new Error('كلمة المرور يجب أن تكون بين 8 و256 حرفاً.'),{statusCode:400});
  const ownerId=await getPrimaryOwnerId();const sql=getNeonSql();
  const existing=await sql`SELECT id FROM public.app_login_credentials WHERE owner_id=${ownerId} LIMIT 1`;
  if((existing as any[]).length)throw Object.assign(new Error('تم إعداد بيانات الدخول في Neon بالفعل؛ التهيئة لمرة واحدة مغلقة.'),{statusCode:409});
  const salt=crypto.randomBytes(32).toString('hex');
  const hash=(await deriveLoginPassword(cleanPassword,salt)).toString('hex');
  const rows=await sql`INSERT INTO public.app_login_credentials(owner_id,username,password_hash,password_salt,password_kdf,password_kdf_params,is_enabled,initialized_at,password_updated_at,updated_at)
    VALUES(${ownerId},${cleanUsername},${hash},${salt},'scrypt',${JSON.stringify({N:32768,r:8,p:1,keylen:64})}::jsonb,true,now(),now(),now())
    ON CONFLICT DO NOTHING RETURNING username`;
  if(!(rows as any[]).length)throw Object.assign(new Error('تعذر إتمام التهيئة؛ قد تكون بيانات الدخول أُنشئت بالفعل. أعد تحميل الصفحة.'),{statusCode:409});
  return{success:true,message:'تم إعداد تسجيل الدخول الآمن في Neon. يمكنك الآن تسجيل الدخول بالبيانات التي أدخلتها.'};
}
export async function loginAccount(username:string,password:string,_deviceFingerprint=''){
  const suppliedUsername=String(username||'').trim().toLowerCase();
  const suppliedPassword=String(password||'');
  const ownerId=await getPrimaryOwnerId();const sql=getNeonSql();
  const rows=await sql`SELECT username,password_hash,password_salt,password_kdf,password_kdf_params FROM public.app_login_credentials WHERE owner_id=${ownerId} AND is_enabled=true LIMIT 1`;
  const credential=(rows as any[])[0];
  let valid=false;let expectedUsername='';
  if(credential){
    expectedUsername=String(credential.username||'');
    const params=credential.password_kdf_params||{};
    if(credential.password_kdf==='scrypt'&&Number(params.N)===32768&&Number(params.r)===8&&Number(params.p)===1&&Number(params.keylen)===64){
      const candidate=(await deriveLoginPassword(suppliedPassword,String(credential.password_salt||''))).toString('hex');
      valid=suppliedUsername===expectedUsername&&safeHexEqual(candidate,String(credential.password_hash||''));
    }
  }else{
    expectedUsername=getLoginUsername();
    const expectedPassword=getLoginPassword();
    valid=constantTimeEqual(suppliedUsername,expectedUsername)&&constantTimeEqual(suppliedPassword,expectedPassword);
  }
  if(!valid)throw Object.assign(new Error('اسم المستخدم أو كلمة المرور غير صحيح.'),{statusCode:401});
  return{token:createSession(ownerId,expectedUsername),user:{id:ownerId,username:expectedUsername,name:process.env.APP_LOGIN_DISPLAY_NAME||expectedUsername,role:'lawyer',status:'active'}};
}
export async function registerAccount(){throw Object.assign(new Error('إنشاء الحسابات معطل في النسخة الشخصية.'),{statusCode:403});}
export async function getCurrentAccount(req:any){
  const {session,user}=await requireActiveSession(req);
  return{id:user.id,username:user.username,name:user.display_name,role:'lawyer',status:'active'};
}
export async function consumeOperation(req:any,serviceName:string){
  await requireActiveSession(req);if(!serviceName||String(serviceName).length>120)throw new Error('اسم الخدمة غير صالح.');
  return{success:true,remainingCredits:0,trialRemaining:0,message:`تم تنفيذ خدمة ${serviceName} بنجاح.`};
}
export async function redeemCode(){throw Object.assign(new Error('الشحن وأكواد الشحن غير متاحة في النسخة الحالية.'),{statusCode:403});}
export async function generateRechargeCode(){requireAdmin({headers:{'x-admin-session':''}});throw Object.assign(new Error('أكواد الشحن غير مدعومة في هذه النسخة.'),{statusCode:403});}
export async function listAccounts(req:any){requireAdmin(req);const ownerId=await getPrimaryOwnerId();const sql=getNeonSql();const rows=await sql`SELECT username FROM public.app_login_credentials WHERE owner_id=${ownerId} AND is_enabled=true LIMIT 1`;const username=String((rows as any[])[0]?.username||getLoginUsername());return[{id:ownerId,username,display_name:process.env.APP_LOGIN_DISPLAY_NAME||username,role:'lawyer',account_status:'active'}];}
export async function adjustAccountBalance(){throw Object.assign(new Error('الأرصدة وإدارتها غير متاحة في النسخة الحالية.'),{statusCode:403});}
export async function deleteAccount(){throw Object.assign(new Error('حذف الحساب الأساسي غير متاح.'),{statusCode:403});}

async function consumePersistentRateLimit(scope:string,identity:string,limit:number,windowMs:number){
  const sql=getNeonSql();const windowStart=new Date(Math.floor(Date.now()/windowMs)*windowMs);
  const subjectHash=crypto.createHmac('sha256',sessionSecret()).update(scope+'|'+identity).digest('hex');
  const rows=await sql`INSERT INTO public.app_rate_limits(scope,subject_hash,window_started_at,request_count,updated_at) VALUES(${scope.slice(0,120)},${subjectHash},${windowStart},1,now()) ON CONFLICT(scope,subject_hash,window_started_at) DO UPDATE SET request_count=public.app_rate_limits.request_count+1,updated_at=now() RETURNING request_count`;
  if(Number((rows as any[])[0]?.request_count||0)>limit)throw Object.assign(new Error('وصل الحساب إلى حد الاستخدام المؤقت. يرجى الانتظار ثم المحاولة مجدداً.'),{statusCode:429,retryAfter:Math.max(1,Math.ceil((windowStart.getTime()+windowMs-Date.now())/1000))});
}
export async function enforceAiCooldown(req:any,validatedSession?:{userId:string}){
  const session=validatedSession||(await requireActiveSession(req)).session;
  // This deployment has one authorized owner; the previous per-user aggregate
  // throttle is intentionally not used to avoid charging or blocking the owner.
  return{session};
}
