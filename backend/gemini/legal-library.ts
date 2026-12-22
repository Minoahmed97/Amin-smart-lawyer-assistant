import fs from 'node:fs';
import path from 'node:path';

/** مكتبة النصوص القانونية: ملفات ‎.txt داخل مجلد legal-library (انظر README.md فيه). */
type Passage = { law: string; source: string; text: string; terms: Set<string> };

const STOP = new Set(['ماده', 'قانون', 'علي', 'الي', 'التي', 'الذي', 'هذا', 'هذه', 'ذلك', 'كان', 'يكون', 'غير', 'بين', 'بعد', 'قبل', 'عند', 'اذا', 'لها', 'منه', 'فيه', 'عليه', 'محكمه', 'دعوي', 'حكم']);

function normalize(value: string): string {
  return value
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function termsOf(value: string): Set<string> {
  const words = normalize(value).match(/[\u0621-\u064A]{3,}/g) || [];
  return new Set(words
    .map((word) => word.replace(/^(?:وال|بال|كال|فال|لل|ال)(?=.{3,})/, ''))
    .filter((word) => !STOP.has(word)));
}

let cache: Passage[] | null = null;

function loadLibrary(dir: string): Passage[] {
  if (!fs.existsSync(dir)) return [];
  const passages: Passage[] = [];
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.txt')).sort()) {
    const raw = fs.readFileSync(path.join(dir, file), 'utf-8').replace(/^\uFEFF/, '').replace(/\r/g, '');
    const law = raw.match(/^#\s*(.+)$/m)?.[1]?.trim() || file.replace(/\.txt$/, '');
    const source = raw.match(/^المصدر\s*:\s*(.+)$/m)?.[1]?.trim() || 'غير مذكور';
    const body = raw.replace(/^#.*$/m, '').replace(/^المصدر\s*:.*$/m, '');
    // كل مادة (سطر يبدأ بـ «مادة 5» أو «المادة ٥») أو كل مقطع يفصله «---» وحدة مستقلة.
    for (const part of body.split(/^---\s*$|(?=^\s*(?:ال)?مادة\s*[(\[]?\s*[0-9٠-٩]+)/m)) {
      const text = part.trim();
      if (text.length >= 20) passages.push({ law, source, text, terms: termsOf(`${law} ${text}`) });
    }
  }
  return passages;
}

export function buildLegalLibraryContext(queryParts: unknown[], dir?: string, maxCharacters = 18000): string {
  let passages: Passage[];
  try {
    passages = dir ? loadLibrary(dir) : (cache ??= loadLibrary(path.join(process.cwd(), 'legal-library')));
  } catch (error: any) {
    console.warn('[legal-library] could not be read:', error?.message || error);
    return '';
  }
  const query = [...termsOf(queryParts.filter((part) => typeof part === 'string').join('\n'))];
  if (!passages.length || !query.length) return '';

  // الكلمة النادرة في المكتبة أقوى دلالة من الكلمة المتكررة.
  const weight = new Map(query.map((term) => [term, Math.log(1 + passages.length / (1 + passages.filter((p) => p.terms.has(term)).length))]));
  const ranked = passages
    .map((passage) => {
      const hits = query.filter((term) => passage.terms.has(term));
      const score = hits.reduce((sum, term) => sum + (weight.get(term) || 0), 0) / Math.sqrt(20 + passage.terms.size);
      return { passage, score, hits: hits.length };
    })
    .filter((item) => item.hits >= 2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 15);

  const blocks: string[] = [];
  let used = 0;
  for (const { passage } of ranked) {
    const block = `[${passage.law} — المصدر: ${passage.source}]\n${passage.text}`;
    if (used + block.length > maxCharacters) continue;
    blocks.push(block);
    used += block.length;
  }
  if (!blocks.length) return '';
  console.info('[legal-library] passages attached', { count: blocks.length, characters: used });

  return `[مكتبة النصوص القانونية — نصوص مختارة آلياً وقد لا تكون كل ما ينطبق]
هذه نصوص قانونية وليست وقائع للقضية. استخدم منها ما ينطبق فقط، وعند نقل نص مادة أو مبدأ انقله منها كما هو مع اسم القانون ورقم المادة. ما لم يرد فيها لا تنسب له نصاً من الذاكرة، وصرّح بأنه يحتاج إلى تحقق.

${blocks.join('\n\n')}`;
}
