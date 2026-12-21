import { sanitizeGeminiKey, isValidKeyFormat } from './centralKeys.ts';
import { decryptSecret, encryptSecret, fingerprintSecret, getNeonSql, getPrimaryOwnerId, readEncryptedSetting, writeEncryptedSetting } from './neon.ts';

let cachedServerCloudKeys: string[] = [];
let cachedServerCloudKeysAt = 0;
let cachedServerCloudOCRKeys: string[] = [];
let cachedServerCloudOCRKeysAt = 0;
const CACHE_MS = 30_000;

export type GeminiKeyRuntimeStatus = 'not_tested' | 'working' | 'invalid' | 'quota' | 'temporary' | 'error';
function maskManagedGeminiKey(key: string) { const clean = String(key || ''); return clean.length > 8 ? clean.slice(0,4) + '...' + clean.slice(-4) : '****'; }

async function readKeys(table: 'app_gemini_keys' | 'app_gemini_ocr_keys', forceRefresh = false): Promise<string[]> {
  const now = Date.now();
  if (table === 'app_gemini_keys' && !forceRefresh && cachedServerCloudKeysAt && now-cachedServerCloudKeysAt<CACHE_MS) return [...cachedServerCloudKeys];
  if (table === 'app_gemini_ocr_keys' && !forceRefresh && cachedServerCloudOCRKeysAt && now-cachedServerCloudOCRKeysAt<CACHE_MS) return [...cachedServerCloudOCRKeys];
  const sql = getNeonSql(); const ownerId = await getPrimaryOwnerId();
  const rows = table === 'app_gemini_keys'
    ? await sql`SELECT encrypted_key FROM app_gemini_keys WHERE owner_id=${ownerId} AND is_active=true ORDER BY sort_order,created_at,id`
    : await sql`SELECT encrypted_key FROM app_gemini_ocr_keys WHERE owner_id=${ownerId} AND is_active=true ORDER BY sort_order,created_at,id`;
  const keys = (rows as any[]).map(row => { try { return sanitizeGeminiKey(decryptSecret(String(row.encrypted_key||''))); } catch { return ''; } }).filter(isValidKeyFormat);
  if (table === 'app_gemini_keys') { cachedServerCloudKeys=keys; cachedServerCloudKeysAt=now; }
  else { cachedServerCloudOCRKeys=keys; cachedServerCloudOCRKeysAt=now; }
  return [...keys];
}
export async function fetchServerCloudGeminiKeys(_timeoutMs?: number, forceRefresh=false): Promise<string[]> { return readKeys('app_gemini_keys',forceRefresh); }

export async function fetchServerCloudGeminiKeyRuntimeStatuses(): Promise<Array<{masked:string;runtimeStatus:GeminiKeyRuntimeStatus;lastModel:string|null;lastError:string|null;lastAttemptAt:string|null}>> {
  const sql=getNeonSql(); const ownerId=await getPrimaryOwnerId();
  // Use only columns present in the deployed app_gemini_keys schema.
  const rows=await sql`SELECT encrypted_key,status,last_error,last_checked_at FROM app_gemini_keys WHERE owner_id=${ownerId} ORDER BY sort_order,created_at,id`;
  return (rows as any[]).map(row=>{
    let key=''; try { key=decryptSecret(String(row.encrypted_key||'')); } catch {}
    const status=String(row.status||'not_tested');
    return {masked:maskManagedGeminiKey(sanitizeGeminiKey(key)),runtimeStatus:(['not_tested','working','invalid','quota','temporary','error'].includes(status)?status:'not_tested') as GeminiKeyRuntimeStatus,lastModel:null,lastError:typeof row.last_error==='string'?row.last_error:null,lastAttemptAt:row.last_checked_at?new Date(row.last_checked_at).toISOString():null};
  });
}
export async function recordServerCloudGeminiKeyAttempt(geminiKey:string,model:string,runtimeStatus:Exclude<GeminiKeyRuntimeStatus,'not_tested'>,errorMessage?:string):Promise<void>{
  const clean=sanitizeGeminiKey(geminiKey); if(!isValidKeyFormat(clean)) return;
  const sql=getNeonSql(); const ownerId=await getPrimaryOwnerId(); const fingerprint=fingerprintSecret(clean);
  const diagnostic=[String(model||'').slice(0,120),errorMessage?String(errorMessage).slice(0,360):''].filter(Boolean).join(' — ').slice(0,500);
  const rows=await sql`UPDATE app_gemini_keys SET status=${runtimeStatus},last_error=${diagnostic||null},last_checked_at=now(),last_used_at=now(),success_count=success_count+${runtimeStatus==='working'?1:0},failure_count=failure_count+${runtimeStatus==='working'?0:1},updated_at=now() WHERE owner_id=${ownerId} AND key_fingerprint=${fingerprint} RETURNING id`;
  if(!(rows as any[]).length) throw new Error('لم يتم العثور على مفتاح Gemini لتحديث حالته في Neon.');
}

async function saveKey(table:'app_gemini_keys'|'app_gemini_ocr_keys',raw:string):Promise<boolean>{
  const key=sanitizeGeminiKey(raw); if(!isValidKeyFormat(key)) throw new Error('صيغة مفتاح Gemini غير صالحة.');
  const sql=getNeonSql(); const ownerId=await getPrimaryOwnerId(); const encrypted=encryptSecret(key); const fingerprint=fingerprintSecret(key);
  if(table==='app_gemini_keys') await sql`INSERT INTO app_gemini_keys(owner_id,encrypted_key,key_fingerprint,is_active,status,updated_at) VALUES(${ownerId},${encrypted},${fingerprint},true,'not_tested',now()) ON CONFLICT(owner_id,key_fingerprint) DO UPDATE SET encrypted_key=EXCLUDED.encrypted_key,is_active=true,updated_at=now()`;
  else await sql`INSERT INTO app_gemini_ocr_keys(owner_id,encrypted_key,key_fingerprint,is_active,status,updated_at) VALUES(${ownerId},${encrypted},${fingerprint},true,'not_tested',now()) ON CONFLICT(owner_id,key_fingerprint) DO UPDATE SET encrypted_key=EXCLUDED.encrypted_key,is_active=true,updated_at=now()`;
  if(table==='app_gemini_keys'){cachedServerCloudKeys=[];cachedServerCloudKeysAt=0;}else{cachedServerCloudOCRKeys=[];cachedServerCloudOCRKeysAt=0;}
  return true;
}
async function deleteKey(table:'app_gemini_keys'|'app_gemini_ocr_keys',raw:string):Promise<boolean>{
  const key=sanitizeGeminiKey(raw); if(!isValidKeyFormat(key)) throw new Error('صيغة مفتاح Gemini المراد حذفه غير صالحة.');
  const sql=getNeonSql(); const ownerId=await getPrimaryOwnerId(); const fingerprint=fingerprintSecret(key);
  const rows=table==='app_gemini_keys'
    ? await sql`DELETE FROM app_gemini_keys WHERE owner_id=${ownerId} AND key_fingerprint=${fingerprint} RETURNING id`
    : await sql`DELETE FROM app_gemini_ocr_keys WHERE owner_id=${ownerId} AND key_fingerprint=${fingerprint} RETURNING id`;
  if(!(rows as any[]).length) throw new Error('لم يتم العثور على المفتاح في Neon؛ لم يُعتبر الحذف ناجحاً.');
  if(table==='app_gemini_keys'){cachedServerCloudKeys=[];cachedServerCloudKeysAt=0;}else{cachedServerCloudOCRKeys=[];cachedServerCloudOCRKeysAt=0;}
  return true;
}
export const saveServerCloudGeminiKey=(key:string)=>saveKey('app_gemini_keys',key);
export const deleteServerCloudGeminiKey=(key:string)=>deleteKey('app_gemini_keys',key);
export const fetchServerCloudOCRGeminiKeys=(_timeoutMs?:number)=>readKeys('app_gemini_ocr_keys');
export const saveServerCloudOCRGeminiKey=(key:string)=>saveKey('app_gemini_ocr_keys',key);
export const deleteServerCloudOCRGeminiKey=(key:string)=>deleteKey('app_gemini_ocr_keys',key);

export type OCRGroqFallbackConfig={enabled:boolean;apiKey:string;model:string};
const GROQ_SETTING='ocr_groq_fallback'; const DEFAULT_MODEL='qwen/qwen3.8-27b';
let cachedGroq:OCRGroqFallbackConfig|null=null; let cachedGroqAt=0;
function cleanGroq(value:any):OCRGroqFallbackConfig{
  const o=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
  const apiKey=typeof o.apiKey==='string'?o.apiKey.trim():'';
  const configured=typeof o.model==='string'&&o.model.trim()?o.model.trim().slice(0,100):DEFAULT_MODEL;
  const model=['meta-llama/llama-3.2-11b-vision-preview','meta-llama/llama-3.2-90b-vision-preview','qwen/qwen3.6-27b'].includes(configured)?DEFAULT_MODEL:configured;
  return {enabled:o.enabled===true,apiKey:apiKey.startsWith('gsk_')&&apiKey.length>=20?apiKey:'',model};
}
export async function fetchServerCloudOCRGroqFallbackConfig(forceRefresh=false):Promise<OCRGroqFallbackConfig>{
  if(!forceRefresh&&cachedGroq&&Date.now()-cachedGroqAt<15_000)return {...cachedGroq};
  const stored=await readEncryptedSetting(GROQ_SETTING); let parsed:any=null; try{parsed=stored?JSON.parse(stored):null;}catch{}
  cachedGroq=cleanGroq(parsed); cachedGroqAt=Date.now(); return {...cachedGroq};
}
export async function saveServerCloudOCRGroqFallbackConfig(config:OCRGroqFallbackConfig):Promise<boolean>{
  const clean=cleanGroq(config); if(config.apiKey&&!clean.apiKey)throw new Error('صيغة مفتاح Groq غير صحيحة. يجب أن يبدأ المفتاح بـ gsk_.');
  await writeEncryptedSetting(GROQ_SETTING,JSON.stringify(clean)); cachedGroq=clean; cachedGroqAt=Date.now(); return true;
}
export default function handler(_req:any,res:any){return res.status(200).json({ok:true});}
