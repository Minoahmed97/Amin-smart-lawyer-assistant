import JSZip from 'jszip';

/** التعديل على ملف Word الأصلي نفسه: لا يتغير فيه إلا النص الذي تغير. */
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function ownTextNodes(paragraph: Element): Element[] {
  return Array.from(paragraph.getElementsByTagNameNS(W, 't')).filter((node) => {
    let parent = node.parentElement;
    while (parent && !(parent.localName === 'p' && parent.namespaceURI === W)) parent = parent.parentElement;
    return parent === paragraph;
  });
}
const rawText = (p: Element) => ownTextNodes(p).map((node) => node.textContent || '').join('');
const clean = (value: string) => value.replace(/<\/?(?:strong|b|em|i|u|s)>/gi, '').replace(/\*\*|__|^#{1,3}\s*/g, '').replace(/\s+/g, ' ').trim();

async function openTemplate(blob: Blob) {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const entry = zip.file('word/document.xml');
  if (!entry) throw new Error('ملف Word المختار غير صالح.');
  const doc = new DOMParser().parseFromString(await entry.async('text'), 'application/xml');
  const paragraphs = Array.from(doc.getElementsByTagNameNS(W, 'p')).filter((p) => {
    for (let a = p.parentElement; a; a = a.parentElement) if (a.localName === 'Fallback' && a.namespaceURI === MC) return false;
    return Boolean(clean(rawText(p)));
  });
  return { zip, doc, paragraphs };
}

/** نص النموذج: سطر لكل فقرة. */
export async function extractTemplateText(blob: Blob): Promise<string> {
  const { paragraphs } = await openTemplate(blob);
  return paragraphs.map((p) => clean(rawText(p))).join('\n');
}

/** يستبدل الجزء المختلف فقط (على حدود الكلمات) فيبقى تنسيق باقي الفقرة كما هو. */
function setText(paragraph: Element, next: string): void {
  const nodes = ownTextNodes(paragraph);
  const old = nodes.map((node) => node.textContent || '').join('');
  if (!nodes.length || old === next) return;
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start += 1;
  while (start > 0 && !/\s/.test(old[start - 1])) start -= 1;
  let tail = 0;
  while (tail < old.length - start && tail < next.length - start && old[old.length - 1 - tail] === next[next.length - 1 - tail]) tail += 1;
  while (tail > 0 && !/\s/.test(old[old.length - tail])) tail -= 1;
  const end = old.length - tail;
  const insert = next.slice(start, next.length - tail);
  let offset = 0;
  let inserted = false;
  nodes.forEach((node, index) => {
    const value = node.textContent || '';
    const from = offset;
    const to = from + value.length;
    offset = to;
    const takesInsert = !inserted && (to > start || index === nodes.length - 1);
    const before = value.slice(0, Math.max(0, start - from));
    const after = value.slice(Math.max(0, end - from));
    node.textContent = before + (takesInsert ? insert : '') + after;
    node.setAttribute('xml:space', 'preserve');
    if (takesInsert) inserted = true;
  });
}

function similarity(a: string, b: string): number {
  if (a === b) return 2;
  const x = new Set(a.split(' '));
  const y = new Set(b.split(' '));
  let common = 0;
  x.forEach((word) => { if (y.has(word)) common += 1; });
  const score = (2 * common) / (x.size + y.size);
  return score >= 0.3 ? score : 0;
}

/** أزواج [قديم، جديد] المتشابهة بترتيبها (أعلى مجموع تشابه). */
function align(oldLines: string[], newLines: string[]): Array<[number, number]> {
  const table = Array.from({ length: oldLines.length + 1 }, () => new Array<number>(newLines.length + 1).fill(0));
  for (let i = oldLines.length - 1; i >= 0; i -= 1) {
    for (let j = newLines.length - 1; j >= 0; j -= 1) {
      const s = similarity(oldLines[i], newLines[j]);
      table[i][j] = Math.max(table[i + 1][j], table[i][j + 1], s ? s + table[i + 1][j + 1] : 0);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < oldLines.length && j < newLines.length;) {
    const s = similarity(oldLines[i], newLines[j]);
    if (s && table[i][j] === s + table[i + 1][j + 1]) pairs.push([i++, j++]);
    else if (table[i][j] === table[i + 1][j]) i += 1;
    else j += 1;
  }
  return pairs;
}

const isFixed = (p: Element) =>
  ['drawing', 'pict', 'sectPr'].some((name) => p.getElementsByTagNameNS(W, name).length > 0) ||
  Array.from(p.parentElement?.children || []).filter((child) => child.localName === 'p').length === 1;

export async function buildDocxFromTemplate(templateBlob: Blob, content: string): Promise<Blob> {
  const { zip, doc, paragraphs } = await openTemplate(templateBlob);
  const oldLines = paragraphs.map((p) => clean(rawText(p)));
  const newLines = content.split(/\r?\n/).map(clean).filter(Boolean);
  if (!newLines.length) throw new Error('المحتوى الجديد فارغ.');

  let i = 0;
  let j = 0;
  let last: Element | null = null;
  for (const [oi, nj] of [...align(oldLines, newLines), [oldLines.length, newLines.length] as [number, number]]) {
    // بين نقطتي تطابق: فقرة مكان فقرة، ثم إضافة الزائد أو حذفه.
    while (i < oi && j < nj) { setText(paragraphs[i], newLines[j++]); last = paragraphs[i++]; }
    while (j < nj) {
      const reference: Element = last || paragraphs[i] || paragraphs[paragraphs.length - 1];
      const copy = reference.cloneNode(true) as Element;
      Array.from(copy.getElementsByTagNameNS(W, 'r'))
        .filter((run) => ['drawing', 'pict'].some((name) => run.getElementsByTagNameNS(W, name).length) || run.getElementsByTagNameNS(MC, 'AlternateContent').length)
        .forEach((run) => run.remove());
      Array.from(copy.getElementsByTagNameNS(W, 'sectPr')).forEach((node) => node.remove());
      if (!ownTextNodes(copy).length) {
        const run = copy.appendChild(doc.createElementNS(W, 'w:r'));
        run.appendChild(doc.createElementNS(W, 'w:t'));
      }
      setText(copy, newLines[j++]);
      reference.parentNode!.insertBefore(copy, last ? reference.nextSibling : reference);
      last = copy;
    }
    while (i < oi) {
      const paragraph = paragraphs[i++];
      if (isFixed(paragraph)) setText(paragraph, '');
      else paragraph.remove();
    }
    if (oi < oldLines.length) {
      setText(paragraphs[oi], newLines[nj]);
      last = paragraphs[oi];
      i = oi + 1;
      j = nj + 1;
    }
  }

  // مربعات النص لها نسخة احتياطية مكررة داخل الملف؛ نزامنها مع الأصلية.
  Array.from(doc.getElementsByTagNameNS(MC, 'AlternateContent')).forEach((block) => {
    const source = block.getElementsByTagNameNS(MC, 'Choice')[0]?.getElementsByTagNameNS(W, 'txbxContent')[0];
    const target = block.getElementsByTagNameNS(MC, 'Fallback')[0]?.getElementsByTagNameNS(W, 'txbxContent')[0];
    if (source && target) target.replaceChildren(...Array.from(source.childNodes).map((node) => node.cloneNode(true)));
  });

  zip.file('word/document.xml', new XMLSerializer().serializeToString(doc));
  return zip.generateAsync({ type: 'blob', mimeType: DOCX_MIME });
}
