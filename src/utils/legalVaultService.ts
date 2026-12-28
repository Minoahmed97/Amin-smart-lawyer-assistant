import { LawModelItem } from '../types.ts';
import { getSessionToken } from '../services/authService.ts';

export type { LawModelItem };

export function getActiveLawyerUserId(): string {
  try {
    const saved = localStorage.getItem('judicial_active_user_id');
    if (saved && saved.trim()) return saved.trim();
    const newId = 'lawyer_' + Math.random().toString(36).substring(2, 9);
    localStorage.setItem('judicial_active_user_id', newId);
    return newId;
  } catch {
    return 'lawyer_default';
  }
}

export function getScopedStorageKey(userId?: string): string {
  const activeId = userId || getActiveLawyerUserId();
  return `_egyptian_legal_models_vault_v5_${activeId}`;
}

type CachedVaultModelAnalysis = {
  id: string;
  searchableText: string;
  styleProfile: string;
  documentType: string;
  courtType: string;
  legalSubject: string;
  sections: string[];
  classificationConfidence: 'high' | 'medium' | 'low';
};

type CachedVaultAnalysis = {
  version: 3;
  vaultSignature: string;
  models: CachedVaultModelAnalysis[];
};

function getVaultAnalysisStorageKey(userId?: string): string {
  return getScopedStorageKey(userId) + '_analysis_v3';
}

function invalidateVaultAnalysis(userId?: string): void {
  try { localStorage.removeItem(getVaultAnalysisStorageKey(userId)); } catch {}
}

function hashVaultContent(value: string): string {
  // FNV-1a over the complete content: same-length edits must invalidate the
  // cached profile just as reliably as additions and deletions.
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function getVaultSignature(models: LawModelItem[]): string {
  return models.map((model) => [
    model.id, model.title || '', model.category || '',
    model.judicialWorkType || '', model.notes || '', model.fileName || '',
    hashVaultContent(String(model.content || '')), model.createdAt || '',
  ].join(':')).join('|');
}

function inferVaultModelProfile(model: LawModelItem): Omit<CachedVaultModelAnalysis, 'id' | 'searchableText' | 'styleProfile'> {
  const content = String(model.content || '').slice(0, 30000);
  const normalized = normalizeVaultText(content);
  const titleAndMetadata = normalizeVaultText(`${model.title || ''} ${model.judicialWorkType || ''} ${model.category || ''}`);
  const has = (pattern: RegExp) => pattern.test(normalized);
  const typeSignals: Array<{ type: string; pattern: RegExp; weight: number }> = [
    { type: 'طعن بالنقض', pattern: /(?:صحيفه|اسباب)?\s*الطعن بالنقض|محكمه النقض/, weight: 12 },
    { type: 'مذكرة تعقيب', pattern: /مذكره.{0,35}تعقيب|تعقيبا على المذكره/, weight: 12 },
    { type: 'مذكرة رد', pattern: /مذكره.{0,35}(?:رد|جوابيه)|الرد على مذكره/, weight: 12 },
    { type: 'مذكرة دفاع', pattern: /مذكره.{0,35}(?:بدفاع|دفاع)|مذكره مقدمه من/, weight: 11 },
    { type: 'صحيفة دعوى صحة توقيع', pattern: /(?:صحيفه دعوي|دعوي) صحه توقيع|دعوى صحه التوقيع/, weight: 12 },
    { type: 'صحيفة دعوى صحة ونفاذ', pattern: /(?:صحيفه دعوي|دعوي) صحه ونفاذ/, weight: 12 },
    { type: 'صحيفة استئناف', pattern: /صحيفه استئناف|استئناف الحكم/, weight: 11 },
    { type: 'صحيفة دعوى', pattern: /صحيفه دعوي|اقامه الدعوي|المدعي.{0,80}المدعي عليه/, weight: 9 },
    { type: 'حافظة مستندات', pattern: /حافظه مستندات|حافظه مستند/, weight: 10 },
    { type: 'إعلان قضائي', pattern: /اعلان على يد محضر|اعلان رسمي/, weight: 10 },
    { type: 'إنذار', pattern: /انذار رسمي|انذار على يد محضر/, weight: 9 },
  ];
  const opening = normalizeVaultText(content.slice(0, 4500));
  const openingMemoType = opening.includes('مذكره تعقيب') || opening.includes('مذكره تعقيبا')
    ? 'مذكرة تعقيب'
    : opening.includes('مذكره رد') || opening.includes('مذكره جوابيه')
      ? 'مذكرة رد'
      : opening.includes('مذكره بدفاع') || opening.includes('مذكره دفاع') || opening.includes('مذكره مقدمه من')
        ? 'مذكرة دفاع'
        : '';
  const scored = typeSignals.map((signal) => {
    const matches = normalized.match(new RegExp(signal.pattern.source, 'g')) || [];
    return { type: signal.type, score: matches.length * signal.weight };
  }).sort((a, b) => b.score - a.score);
  let documentType = openingMemoType || (scored[0]?.score ? scored[0].type : '');
  let classificationConfidence: 'high' | 'medium' | 'low' =
    scored[0]?.score >= 22 ? 'high' : scored[0]?.score >= 10 ? 'medium' : 'low';
  if (!documentType) {
    const fallback = canonicalDocumentType(`${model.judicialWorkType || ''} ${model.title || ''} ${model.category || ''}`);
    documentType = fallback || 'غير محدد';
  }
  // Explicit content evidence outranks a filename/title label; metadata is only a fallback.
  if (scored[0]?.score && scored[0].score >= 10) classificationConfidence = scored[0].score >= 22 ? 'high' : 'medium';
  else if (titleAndMetadata.includes('مذكره')) documentType = canonicalDocumentType(model.judicialWorkType || model.title || 'مذكرة');

  let courtType = '';
  if (has(/مجلس الدوله|محكمه القضاء الاداري|المحكمه الاداريه العليا|هيئه مفوضي الدوله|قضاء اداري/)) courtType = 'مجلس الدولة';
  else if (has(/محكمه النقض|محكمه الاستئناف|المحكمه الابتدائيه|المحكمه الجزئيه|محكمه الاسره|محكمه مدنيه|محكمه الجنح|محكمه الجنايات/)) courtType = 'القضاء العادي';
  if (!courtType) {
    const meta = normalizeVaultText(`${model.category || ''} ${model.notes || ''} ${model.title || ''}`);
    if (meta.includes('مجلس الدوله') || meta.includes('اداري')) courtType = 'مجلس الدولة';
    else if (meta.includes('مدني') || meta.includes('جنائي') || meta.includes('اسره') || meta.includes('ابتدائي')) courtType = 'القضاء العادي';
  }

  const subjects = [
    'صحة توقيع','صحة ونفاذ','تعويض','فسخ عقد','مطالبة مالية','إيجارات','طرد للغصب',
    'أحوال شخصية','نفقة','طلاق','حضانة','ميراث','جنائي','تزوير','شيك','عمالي',
    'قرار إداري','إلغاء قرار إداري','تسوية معاش','بدلات','إجازة مرضية','أقدمية',
  ];
  const subjectScores = subjects.map((subject) => {
    const normalizedSubject = normalizeVaultText(subject);
    const occurrences = normalized.split(normalizedSubject).length - 1;
    return { subject, score: occurrences };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
  const legalSubject = subjectScores.slice(0, 4).map((item) => item.subject).join('، ') || 'غير محدد';

  const sectionPatterns: Array<[RegExp, string]> = [
    [/^(?:الوقائع|وقائع الدعوى|موجز الوقائع)/m, 'الوقائع'],
    [/^(?:الدفاع|أوجه الدفاع|الدفوع|أسباب الدفاع)/m, 'الدفوع والدفاع'],
    [/^(?:الأسانيد القانونية|السند القانوني|وحيث إن)/m, 'الأسانيد القانونية'],
    [/^(?:الطلبات الختامية|الطلبات|بناء عليه|لهذه الأسباب)/m, 'الطلبات الختامية'],
    [/^(?:الموضوع|موضوع الدعوى)/m, 'الموضوع'],
    [/^(?:لدى محكمة|محكمة|السيد الأستاذ)/m, 'الافتتاح القضائي'],
  ];
  const normalizedLines = content.split(/\r?\n/).map((line) => normalizeVaultText(line)).filter(Boolean);
  const sections = sectionPatterns
    .filter(([pattern]) => normalizedLines.some((line) => pattern.test(line)))
    .map(([, label]) => label);
  return { documentType, courtType: courtType || 'غير محدد', legalSubject, sections, classificationConfidence };
}

function getCachedVaultAnalysis(models: LawModelItem[], userId?: string): CachedVaultAnalysis {
  const vaultSignature = getVaultSignature(models);
  const cacheKey = getVaultAnalysisStorageKey(userId);
  try {
    const raw = localStorage.getItem(cacheKey);
    const cached = raw ? JSON.parse(raw) as CachedVaultAnalysis : null;
    if (cached?.version === 3 && cached.vaultSignature === vaultSignature &&
        Array.isArray(cached.models) && cached.models.length === models.length &&
        cached.models.every((item) => typeof item.documentType === 'string' && typeof item.courtType === 'string')) {
      return cached;
    }
  } catch {}

  // This is the one-time local extraction for the current vault version.
  // Only compact descriptors are cached; source pleadings remain in the vault.
  const analysis: CachedVaultAnalysis = {
    version: 3,
    vaultSignature,
    models: models.map((model) => ({
      id: model.id,
      searchableText: [...topicTokens(
        `${model.title || ''} ${model.category || ''} ${model.judicialWorkType || ''} ${model.notes || ''} ${String(model.content || '').slice(0, 24000)}`,
      )].join(' '),
      styleProfile: deriveStyleProfile(String(model.content || ''), true),
      ...inferVaultModelProfile(model),
    })),
  };
  try { localStorage.setItem(cacheKey, JSON.stringify(analysis)); } catch (error) {
    console.warn('Could not persist the compact lawyer-vault profile:', error);
  }
  return analysis;
}

export function getLawModelAnalyses(userId?: string): Record<string, CachedVaultModelAnalysis> {
  const models = getAllLawModels(userId).filter((model) => String(model.content || '').trim());
  return Object.fromEntries(getCachedVaultAnalysis(models, userId).models.map((profile) => [profile.id, profile]));
}

async function sendVaultRequest(method:'GET'|'POST'|'DELETE',body?:any,id?:string){
 const token=getSessionToken();if(!token)return null;
 const headers:Record<string,string>={Authorization:`Bearer ${token}`};if(body)headers['Content-Type']='application/json';
 const response=await fetch('/api/legal-vault'+(id?'?id='+encodeURIComponent(id):''),{method,headers,...(body?{body:JSON.stringify(body)}:{})});
 const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data?.error||'تعذر مزامنة خزينة النماذج مع Neon.');return data;
}
function scheduleVaultSave(model:LawModelItem,userId?:string){
 if(!getSessionToken())return;
 void sendVaultRequest('POST',{models:[model]}).catch(error=>console.warn('Neon legal vault sync deferred:',error));
}
export async function syncLegalVaultWithNeon(userId?:string):Promise<void>{
 const local=getAllLawModels(userId);
 const data=await sendVaultRequest('GET');if(!data||!Array.isArray(data.models))return;
 const server=data.models as LawModelItem[];
 if(!server.length&&local.length){await sendVaultRequest('POST',{models:local});}
 else if(local.length){
  const serverIds=new Set(server.map(item=>item.id));
  const missing=local.filter(item=>!serverIds.has(item.id));
  if(missing.length)await sendVaultRequest('POST',{models:missing});
 }
 const latest=await sendVaultRequest('GET');
 if(Array.isArray(latest?.models))localStorage.setItem(getScopedStorageKey(userId),JSON.stringify(latest.models));
 invalidateVaultAnalysis(userId);
}

export function getAllLawModels(userId?: string): LawModelItem[] {
  const scopedKey = getScopedStorageKey(userId);

  const removeSystemModels = (models: LawModelItem[]): LawModelItem[] => {
    const customModels = models.filter((model) => model.source !== 'system');
    if (customModels.length !== models.length) {
      try {
        localStorage.setItem(scopedKey, JSON.stringify(customModels));
      } catch {}
    }
    return customModels;
  };

  try {
    const raw = localStorage.getItem(scopedKey);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      // An existing empty array is a valid, intentionally empty vault.
      if (Array.isArray(parsed)) {
        return removeSystemModels(parsed);
      }
    }

    // Do not automatically import the legacy unscoped vault into an account.
    // That old key has no owner ID, so assigning it to whichever account logs in
    // first can expose another lawyer's models. Keep the legacy data untouched
    // for recovery; only read models stored under this account's scoped key.

    // Start with a genuinely empty user vault. The AI must learn style only
    // from models explicitly saved in this account's own vault.
    localStorage.setItem(scopedKey, JSON.stringify([]));
    return [];
  } catch (e) {
    console.warn('Error reading legal models vault:', e);
    return [];
  }
}

export function saveLawModel( model: Omit<LawModelItem, 'id' | 'createdAt'>, userId?: string ): LawModelItem {
  const current = getAllLawModels(userId);
  const newModel: LawModelItem = {
    ...model,
    id: 'model_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now().toString(36),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    weight: model.weight || 5,
  };
  const updated = [newModel, ...current];
  try {
    localStorage.setItem(getScopedStorageKey(userId), JSON.stringify(updated));
    invalidateVaultAnalysis(userId);
    scheduleVaultSave(newModel,userId);
  } catch (e) {
    console.warn('LocalStorage save error:', e);
  }
  return newModel;
}

export function updateLawModel( id: string, updates: Partial<LawModelItem>, userId?: string ): LawModelItem | null {
  const current = getAllLawModels(userId);
  const index = current.findIndex((m) => m.id === id);
  if (index === -1) return null;

  const updatedItem = { ...current[index], ...updates, updatedAt: new Date().toISOString() };
  current[index] = updatedItem;
  try {
    localStorage.setItem(getScopedStorageKey(userId), JSON.stringify(current));
    invalidateVaultAnalysis(userId);
    scheduleVaultSave(updatedItem,userId);
  } catch (e) {
    console.warn('LocalStorage update error:', e);
  }
  return updatedItem;
}

export function deleteLawModel(id: string, userId?: string): void {
  const current = getAllLawModels(userId);
  const updated = current.filter((m) => m.id !== id);
  try {
    localStorage.setItem(getScopedStorageKey(userId), JSON.stringify(updated));
    invalidateVaultAnalysis(userId);
    if(getSessionToken()) void sendVaultRequest('DELETE',undefined,id).catch(error=>console.warn('Neon legal vault delete deferred:',error));
  } catch (e) {
    console.warn('LocalStorage delete error:', e);
  }
}

export function clearAllLawModels(userId?: string): void {
  try {
    localStorage.setItem(getScopedStorageKey(userId), JSON.stringify([]));
    invalidateVaultAnalysis(userId);
    if(getSessionToken()) void sendVaultRequest('DELETE').catch(error=>console.warn('Neon legal vault clear deferred:',error));
  } catch (e) {
    console.warn('LocalStorage clear error:', e);
  }
}

function normalizeVaultText(value: string): string {
  return (value || '')
    .toLowerCase()
    .replace(/[ًٌٍَُِّْـ]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/[^\u0600-\u06FFa-z0-9\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canonicalDocumentType(value: string): string {
  const text = normalizeVaultText(value);
  if (!text) return '';
  // Prefer the most specific judicial-document type before broad categories.
  if (text.includes('حافظة') && text.includes('مستند')) return 'حافظة مستندات';
  if (text.includes('صحيفة') && text.includes('مستند')) return 'صحيفة مستندات';
  if (text.includes('اعادة') && text.includes('اعلان')) return 'اعادة اعلان';
  if (text.includes('طعن') && text.includes('نقض')) return 'طعن بالنقض';
  if (text.includes('استئناف') && (text.includes('صحيفة') || text.includes('مذكرة'))) return text.includes('مذكرة') ? 'مذكرة استئناف' : 'صحيفة استئناف';
  if ((text.includes('الغاء') || text.includes('إلغاء')) && (text.includes('صحيفة') || text.includes('دعوى') || text.includes('عريضة'))) return 'صحيفة دعوى الغاء';
  if (text.includes('مذكرة') && (text.includes('تعقيب') || text.includes('تعقيبا'))) return 'مذكرة تعقيب';
  if (text.includes('مذكرة') && (text.includes('رد') || text.includes('جوابية'))) return 'مذكرة رد';
  if (text.includes('مذكرة') && (text.includes('دفاع') || text.includes('بدفاع'))) return 'مذكرة دفاع';
  if (text.includes('انذار')) return 'انذار';
  if ((text.includes('صحيفة') || text.includes('عريضة')) && (text.includes('دعوى') || text.includes('افتتاح'))) return 'صحيفة دعوى';
  if (text.includes('تفنيد') || (!text.includes('مذكرة') && text.includes('رد') && text.includes('مستند'))) return 'تفنيد مستندات';
  if (text.includes('اعلان') && (text.includes('قضائي') || text.includes('رسمي'))) return 'اعلان قضائي';
  if (text.includes('اعلان')) return 'اعلان';
  if (text.includes('مذكرة')) return 'مذكرة';
  return text;
}

function modelTypeText(model: LawModelItem): string {
  return `${model.judicialWorkType || ''} ${model.category || ''} ${model.title || ''}`;
}

function modelMatchesRequestedType(model: LawModelItem, requestedType: string, profile?: CachedVaultModelAnalysis): boolean {
  const requested = canonicalDocumentType(requestedType);
  if (!requested) return false;

  if (profile && profile.classificationConfidence !== 'low' && profile.documentType && profile.documentType !== 'غير محدد') {
    const analyzedType = canonicalDocumentType(profile.documentType);
    if (requested === 'مذكرة') return analyzedType.startsWith('مذكرة');
    if (requested.startsWith('مذكرة')) return analyzedType === requested || analyzedType === 'مذكرة';
    return analyzedType === requested;
  }

  // Match each metadata field independently. Do not inspect model.content or
  // case facts to choose a reference, because that can pull in another case's
  // document simply because its facts happen to be similar.
  const title = String(model.title || '').trim();
  const titleType = canonicalDocumentType(title);
  const genericTypes = new Set(['مذكرة', 'صحيفة دعوى', 'مستند عام', 'مستند']);
  // A specific title is stronger evidence than broad category metadata.
  // For example, "دعوى صحة توقيع" must never become a memo merely because
  // its category was saved as "مذكرة / مستند عام".
  if (titleType && !genericTypes.has(titleType)) {
    if (requested === 'مذكرة') return titleType.startsWith('مذكرة');
    if (requested.startsWith('مذكرة')) return titleType === requested || titleType === 'مذكرة';
    return titleType === requested;
  }

  const metadata = [model.judicialWorkType, model.category]
    .map((value) => String(value || '').trim())
    .filter(Boolean);
  if (metadata.some((value) => {
    const type = canonicalDocumentType(value);
    if (!type) return false;
    if (requested === 'مذكرة') return type.startsWith('مذكرة');
    if (requested.startsWith('مذكرة')) return type === requested || type === 'مذكرة';
    return type === requested;
  })) return true;

  const normalizedRequested = normalizeVaultText(requestedType);
  const requestedTokens = new Set(normalizedRequested.split(/\s+/).filter((token) => token.length >= 3));
  if (!requestedTokens.size) return false;

  // For custom document names, use metadata-token overlap only. The body of
  // the old legal document is deliberately excluded from type matching.
  const bestOverlap = metadata.reduce((best, value) => {
    const normalized = normalizeVaultText(value);
    if (!normalized) return best;
    if (normalized.includes(normalizedRequested)) return 1;
    const modelTokens = new Set(normalized.split(/\s+/).filter((token) => token.length >= 3));
    let overlap = 0;
    requestedTokens.forEach((token) => { if (modelTokens.has(token)) overlap += 1; });
    return Math.max(best, overlap / requestedTokens.size);
  }, 0);
  return bestOverlap >= 0.5;
}

type LawVaultSearchCriteria = {
  courtType?: string;
  briefType?: string;
  judicialWorkType?: string;
  factsOrSubject?: string;
};

const VAULT_TOPIC_STOP_WORDS = new Set([
  'من', 'في', 'على', 'الى', 'عن', 'مع', 'بين', 'لدى', 'امام', 'ان', 'كان', 'كانت', 'يكون', 'تكون',
  'التي', 'الذي', 'الذين', 'هذا', 'هذه', 'ذلك', 'تلك', 'هناك', 'حيث', 'لما', 'بما', 'مما', 'وقد',
  'كما', 'ثم', 'او', 'ولا', 'لا', 'لم', 'لن', 'ما', 'هو', 'هي', 'هم', 'نحن', 'انا', 'كل', 'بعض',
  'اي', 'حال', 'بشان', 'بموجب', 'طبقا', 'وفقا', 'بناء', 'عليه', 'عليها', 'اليه', 'منها', 'عنه',
  'لها', 'له', 'حتى', 'منذ', 'خلال', 'بعد', 'قبل', 'عند', 'دون', 'غير', 'كانوا', 'محكمه',
  'المحكمه', 'دعوي', 'الدعوي', 'قضيه', 'القضيه', 'نزاع', 'النزاع', 'قانون', 'قانوني', 'قانونيه',
  'قضائي', 'قضائيه', 'مستند', 'المستند', 'مذكره', 'دفاع', 'طلب', 'الطلب', 'المدعي', 'المدعى',
  'الخصم', 'الموكل', 'محامي', 'المحامي', 'طرف', 'اطراف', 'الاطراف', 'الاوراق', 'اوراق', 'وقائع',
  'الوقائع', 'موضوع', 'الموضوع', 'المطلوب', 'المهمة', 'مهمه', 'العمل', 'صياغه', 'صيغه', 'مستندات',
]);

function topicTokens(value: string): Set<string> {
  const tokens = normalizeVaultText(value)
    .split(' ')
    .filter((token) => token.length >= 3 && !VAULT_TOPIC_STOP_WORDS.has(token));
  // Use the whole bounded text sample; an early-token cutoff can miss the
  // decisive subject matter that appears later in a long pleading.
  return new Set(tokens);
}

function rankVaultModels(models: LawModelItem[], criteria: LawVaultSearchCriteria, userId?: string): Array<{ model: LawModelItem; score: number; index: number; modelDocFamily: string; modelLegalFamily: string; exactTypeMatch: boolean; sameLegalFamily: boolean; sameCourt: boolean; sameDocumentFamily: boolean }> {
  const requestedType = criteria.judicialWorkType || criteria.briefType || '';
  const requestedDocFamily = documentFamily(requestedType);
  const requestedLegalFamily = legalFamily(`${criteria.courtType || ''} ${requestedType} ${criteria.factsOrSubject || ''}`);
  const normalizedCourt = normalizeVaultText(criteria.courtType || '');
  const courtTokens = topicTokens(criteria.courtType || '');
  const requestedTokens = topicTokens(String(criteria.factsOrSubject || '').slice(0, 16000));
  const vaultAnalysis = getCachedVaultAnalysis(models, userId);
  const profileById = new Map(vaultAnalysis.models.map((profile) => [profile.id, profile]));

  // Requested document/work type is the primary constraint. Court and legal
  // family follow; topic overlap distinguishes only otherwise suitable models.
  const modelTokens = models.map((model) => {
    const profile = profileById.get(model.id);
    return topicTokens(`${profile?.searchableText || ''} ${profile?.legalSubject || ''} ${profile?.documentType || ''} ${profile?.courtType || ''}`);
  });
  const documentFrequency = new Map<string, number>();
  modelTokens.forEach((tokens) => tokens.forEach((token) => documentFrequency.set(token, (documentFrequency.get(token) || 0) + 1)));
  const tokenWeight = (token: string) => 1 + Math.log((models.length + 1) / ((documentFrequency.get(token) || 0) + 1));
  const totalTopicWeight = [...requestedTokens].reduce((sum, token) => sum + tokenWeight(token), 0);

  // Subject words of the requested work (e.g. صحة توقيع، أجازة مرضية) matched against the model title.
  const generic = new Set('صحيفة عريضة دعوى مذكرة بدفاع محكمة في على من'.split(' ').map((w) => normalizeVaultText(w)));
  const subjectWords = normalizeVaultText(requestedType).split(/\s+/).filter((w) => w.length > 1 && !generic.has(w));
  const subjectHits = (model: LawModelItem) => {
    const title = normalizeVaultText(`${model.judicialWorkType || ''} ${model.title || ''}`);
    return subjectWords.filter((w) => title.includes(w)).length;
  };

  return models.map((model, index) => {
    const profile = profileById.get(model.id);
    const meta = `${model.judicialWorkType || ''} ${model.title || ''} ${model.category || ''} ${model.notes || ''}`;
    const normalizedMeta = normalizeVaultText(meta);
    const normalizedContent = normalizeVaultText(String(model.content || '').slice(0, 12000));
    const modelMetaTokens = topicTokens(`${meta} ${profile?.documentType || ''} ${profile?.legalSubject || ''}`);
    const modelLegalFamily = legalFamily(`${profile?.courtType || ''} ${profile?.legalSubject || ''} ${meta}`);
    const modelDocFamily = documentFamily(profile?.documentType || `${model.judicialWorkType || ''} ${model.title || ''} ${model.category || ''}`);
    let score = 0;

    if (totalTopicWeight > 0) {
      const matchedTopicWeight = [...requestedTokens]
        .filter((token) => modelTokens[index].has(token))
        .reduce((sum, token) => sum + tokenWeight(token), 0);
      score += Math.round((matchedTopicWeight / totalTopicWeight) * 100);

      const matchedMetadataWeight = [...requestedTokens]
        .filter((token) => modelMetaTokens.has(token))
        .reduce((sum, token) => sum + tokenWeight(token), 0);
      score += Math.round((matchedMetadataWeight / totalTopicWeight) * 12);
    }

    if (normalizedCourt) {
      if (normalizedMeta.includes(normalizedCourt) || normalizedContent.includes(normalizedCourt)) {
        score += 30;
      } else if (courtTokens.size) {
        const courtOverlap = [...courtTokens].filter((token) => modelTokens[index].has(token)).length / courtTokens.size;
        if (courtOverlap >= 0.6) score += 21;
        else if (courtOverlap >= 0.35) score += 9;
      }
    }

    if (requestedLegalFamily) {
      if (modelLegalFamily === requestedLegalFamily) score += 35;
      else if (modelLegalFamily && modelLegalFamily !== requestedLegalFamily) score -= 28;
    }

    if (requestedDocFamily) {
      if (modelDocFamily === requestedDocFamily) score += 55;
      else if (modelDocFamily && modelDocFamily !== requestedDocFamily) score -= 45;
      if (modelMatchesRequestedType(model, requestedType, profile)) score += 100;
      else score -= 35;
    } else if (requestedType) {
      const requestedTypeTokens = topicTokens(requestedType);
      if ([...requestedTypeTokens].some((token) => modelMetaTokens.has(token))) score += 16;
    }

    // Weight is a small tie-breaker only. It must never override a much closer
    // case subject, court, or judicial-work type.
    score += Math.max(1, Math.min(5, Number(model.weight) || 3));
    return { model, score, index, modelDocFamily, modelLegalFamily, exactTypeMatch: modelMatchesRequestedType(model, requestedType, profile), sameLegalFamily: Boolean(requestedLegalFamily && modelLegalFamily === requestedLegalFamily), sameCourt: Boolean(normalizedCourt && (normalizeVaultText(profile?.courtType || '').includes(normalizedCourt) || normalizedMeta.includes(normalizedCourt) || normalizedContent.includes(normalizedCourt))), sameDocumentFamily: Boolean(requestedDocFamily && modelDocFamily === requestedDocFamily) };
  }).sort((a, b) => Number(b.exactTypeMatch) - Number(a.exactTypeMatch) || subjectHits(b.model) - subjectHits(a.model) || Number(b.sameDocumentFamily) - Number(a.sameDocumentFamily) || Number(b.sameLegalFamily) - Number(a.sameLegalFamily) || Number(b.sameCourt) - Number(a.sameCourt) || b.score - a.score || a.index - b.index);
}

export function findSimilarModels(criteria: LawVaultSearchCriteria, userId?: string): LawModelItem[] {
  const models = getAllLawModels(userId).filter((model) => String(model.content || '').trim());
  return rankVaultModels(models, criteria, userId).map((item) => item.model);
}

/** Return a drafting exemplar only when its document type is compatible. */
export function findBestDraftingModel(criteria: LawVaultSearchCriteria, userId?: string): LawModelItem | null {
  const models = getAllLawModels(userId).filter((model) => String(model.content || '').trim());
  const best = rankVaultModels(models, criteria, userId)
    .find((item) => item.exactTypeMatch);
  return best?.model || null;
}

function countPhrase(text: string, phrase: string): number {
  const normalizedText = normalizeVaultText(text);
  const normalizedPhrase = normalizeVaultText(phrase);
  if (!normalizedText || !normalizedPhrase) return 0;
  return normalizedText.split(normalizedPhrase).length - 1;
}

function deriveStyleProfile(content: string, includeStructure: boolean): string {
  const text = (content || '').replace(/\r/g, '').trim();
  if (!text) return 'العينة النصية غير كافية لاستخلاص خصائص أسلوبية.';

  const words = text.match(/[\u0600-\u06FFa-zA-Z0-9]+/g) || [];
  const nonEmptyLines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  const paragraphChunks = text.split(/\n\s*\n+/).map((part) => part.trim()).filter(Boolean);
  const sentences = text.split(/[.!؟؛]+\s*/).map((part) => part.trim()).filter(Boolean);
  const averageSentenceWords = sentences.length
    ? Math.round(sentences.reduce((sum, sentence) => sum + ((sentence.match(/[\u0600-\u06FFa-zA-Z0-9]+/g) || []).length), 0) / sentences.length)
    : 0;
  const averageParagraphWords = paragraphChunks.length
    ? Math.round(paragraphChunks.reduce((sum, paragraph) => sum + ((paragraph.match(/[\u0600-\u06FFa-zA-Z0-9]+/g) || []).length), 0) / paragraphChunks.length)
    : words.length;

  const paragraphStyle = averageParagraphWords < 25
    ? 'فقرات قصيرة ومباشرة في الغالب'
    : averageParagraphWords < 60
      ? 'فقرات متوسطة الطول في الغالب'
      : 'فقرات مطوّلة نسبيًا تتدرج في عرض الفكرة';
  const sentenceStyle = averageSentenceWords < 18
    ? 'جمل قصيرة نسبيًا'
    : averageSentenceWords < 32
      ? 'جمل متوسطة تميل إلى الشرح المتدرج'
      : 'جمل طويلة مترابطة تحتاج الحفاظ على تسلسلها المنطقي';

  const connectors = [
    'وحيث إن', 'ولما كان', 'ولما كان الثابت', 'وإذ كان ذلك',
    'ومن ثم', 'الأمر الذي', 'مما يتعين معه', 'فضلاً عن ذلك',
    'على النحو التالي', 'بناء عليه', 'لهذه الأسباب', 'لذلك',
    'لما تقدم', 'ومؤدى ذلك', 'ولا ينال من ذلك'
  ];
  const commonConnectors = connectors
    .map((phrase) => ({ phrase, count: countPhrase(text, phrase) }))
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 7)
    .map((item) => item.phrase);

  const hasNumberedHeadings = /(?:^|\n)\s*(?:أولاً|اولا|ثانياً|ثانيا|ثالثاً|ثالثا|رابعاً|رابعا|خامساً|خامسا|سادساً|سادسا|[0-9٠-٩]+\s*[).ـ-])/m.test(text);
  const hasColonHeadings = nonEmptyLines.some((line) => line.length <= 90 && /[:：]$/.test(line));
  const styleNotes = [
    `طول المستند المرجعي: ${words.length < 400 ? 'موجز' : words.length < 1200 ? 'متوسط' : 'مفصل'}`,
    paragraphStyle,
    sentenceStyle,
    hasNumberedHeadings ? 'يميل إلى استخدام عناوين أو نقاط مرقمة' : 'لا يظهر اعتماد غالب على الترقيم المتسلسل للعناوين',
    hasColonHeadings ? 'تظهر عناوين موجزة يتبعها نقطتان في بعض المواضع' : 'العناوين المستقلة المنتهية بنقطتين ليست سمة ظاهرة',
    commonConnectors.length ? `روابط تعبيرية متكررة في أسلوب المحامي: ${commonConnectors.join('، ')}` : 'روابط تعبيرية غير كافية للرصد؛ استخدم انتقالات عربية قانونية طبيعية دون افتعال'
  ];

  if (includeStructure) {
    const sectionLabels: Array<[RegExp, string]> = [
      [/^(?:محكمة|لدى محكمة|السيد الأستاذ|إلى السيد|الى السيد|السيد رئيس)/, 'افتتاح قضائي من دون بيانات المكتب'],
      [/^(?:الموضوع|بشأن موضوع|موضوع الطلب)/, 'عرض موضوع المستند'],
      [/^(?:الوقائع|وقائع الدعوى|موجز الوقائع|تتحصل الوقائع)/, 'عرض الوقائع'],
      [/^(?:الدفاع|أوجه الدفاع|الدفوع|الأسباب|أسباب الطلب|من حيث)/, 'عرض الأسباب أو الدفوع'],
      [/^(?:الطلبات|الطلب الختامي|بناء عليه|لهذه الأسباب|لذلك|لما تقدم)/, 'الطلبات أو الخاتمة'],
      [/^(?:وتفضلوا|مقدمه لسيادتكم|وكيل|مع حفظ)/, 'خاتمة أو توقيع']
    ];
    const observedSections: string[] = [];
    for (const line of nonEmptyLines) {
      const normalizedLine = normalizeVaultText(line);
      if (line.length > 110) continue;
      const found = sectionLabels.find(([pattern]) => pattern.test(normalizedLine));
      if (found && !observedSections.includes(found[1])) observedSections.push(found[1]);
    }
    if (observedSections.length) {
      styleNotes.push(`التسلسل البنيوي العام المرصود في نموذج من النوع نفسه: ${observedSections.join(' ← ')}`);
    }
  }

  return styleNotes.join('\n- ');
}

function legalFamily(value: string): string {
  const text = normalizeVaultText(value);
  if (!text) return '';
  if (/(مجلس الدوله|محكمه القضاء الاداري|المحكمه الاداريه العليا|القضاء الاداري|دعوي الغاء|دعوى الغاء|قرار اداري|موظف عام|تاديبي|تأديبي)/.test(text)) return 'مجلس الدولة والقضاء الإداري';
  if (/(جنائي|جنايه|جنحه|نيابه عامه|عقوبه|حبس|متهم|مخدرات|سرقه|تزوير)/.test(text)) return 'جنائي';
  if (/(اسره|احوال شخصيه|طلاق|خلع|نفقه|حضانة|حضانة|رؤيه|رؤية|ميراث)/.test(text)) return 'أحوال شخصية';
  if (/(عمالي|عامل|عمال|فصل تعسفي|اجور|أجور|تأمينات اجتماعيه)/.test(text)) return 'عمالي';
  if (/(تجاري|شركات|افلاس|إفلاس|شيك|تاجر)/.test(text)) return 'تجاري';
  if (/(مدني|تعويض|مسؤوليه مدنيه|مسئوليه مدنيه|ملكيه|ملكية|صحه توقيع|صحة توقيع|فسخ عقد|مطالبه)/.test(text)) return 'مدني';
  return '';
}

function documentFamily(value: string): string {
  const text = canonicalDocumentType(value);
  if (!text) return '';
  if (text.includes('استئناف') && !text.includes('مذكرة')) return 'عريضة أو صحيفة افتتاحية';
  if (text.includes('صحيفة دعوى') || text.includes('عريضة')) return 'عريضة أو صحيفة افتتاحية';
  if (text.includes('مذكرة')) return 'مذكرة';
  if (text.includes('تفنيد')) return 'رد أو تفنيد';
  if (text.includes('انذار')) return 'إنذار';
  if (text.includes('اعلان')) return 'إعلان';
  return text;
}



