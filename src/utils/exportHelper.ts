import JSZip from 'jszip';
import { chooseBestLegalDocTemplate, classifyLegalDocument, getLegalDocTemplate, getLegalDocTemplates, type LegalDocTemplate } from './legalTemplateService.ts';

export interface LegalWordExportOptions {
  userId?: string;
  templateMode?: 'auto' | 'manual';
  templateId?: string;
  courtType?: string;
  workType?: string;
  facts?: string;
  /** Original .docx uploaded for this export; takes precedence over saved templates. */
  templateBlob?: Blob;
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function makeGenericWordBlob(content: string): Blob {
  const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const paragraphs = content.split(/\n\s*\n/).map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br/>')}</p>`).join('');
  const htmlContent = `
    <html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
    <head><meta charset='utf-8'><title>المستند القضائي</title>
    <!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom><w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->
    <style>@page{size:A4;margin:2.5cm 2.5cm 2.5cm 2.5cm;mso-page-orientation:portrait}body{font-family:'Traditional Arabic','Amiri',Arial,sans-serif;font-size:16pt;direction:rtl;text-align:justify;line-height:1.8;color:#000}p{margin-bottom:12pt;line-height:1.8;text-align:justify}h1,h2,h3{font-family:'Traditional Arabic',Arial,sans-serif;font-weight:bold;text-align:center;color:#000}table{border-collapse:collapse;width:100%;margin-bottom:12pt;direction:rtl}th,td{border:1px solid #333;padding:8pt;text-align:right;font-size:14pt}th{background:#f2f2f2;font-weight:bold}</style></head><body>${paragraphs}</body></html>`;
  return new Blob(['\ufeff', htmlContent], { type: 'application/msword;charset=utf-8' });
}

function textOfParagraph(paragraph: Element): string {
  return Array.from(paragraph.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 't'))
    .map((node) => node.textContent || '').join('').trim();
}

function isHeadingLike(text: string, paragraph: Element): boolean {
  const pPr = paragraph.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'pPr')[0];
  const style = pPr?.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'pStyle')[0]?.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'val') || '';
  const align = pPr?.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'jc')[0]?.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'val') || '';
  const rPr = paragraph.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'rPr')[0];
  const bold = !!rPr?.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'b').length;
  return /title|heading|subtitle/i.test(style) || (align === 'center' && bold) || (text.length > 0 && text.length < 65 && /^(الوقائع|الدفاع|الدفوع|أولاً|ثانياً|ثالثاً|الطلبات|بناءً عليه|لذلك|الموضوع|مذكرة|أسباب الطعن|الطلبات الختامية)/.test(text));
}

function isGeneratedHeading(line: string): boolean {
  const trimmed = line.trim();
  return !!trimmed && trimmed.length < 80 && /^(الموضوع|مذكرة|الوقائع|الدفاع|الدفوع|أولاً|ثانياً|ثالثاً|رابعاً|الطلبات|بناءً عليه|لذلك|أسباب الطعن|الطلبات الختامية|أمام محكمة)/.test(trimmed);
}

function replaceDocxBodyXml(documentXml: string, content: string): string {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(documentXml, 'application/xml');
  if (xmlDoc.getElementsByTagName('parsererror').length) throw new Error('ملف وورد القالب يحتوي على XML غير صالح.');
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = xmlDoc.getElementsByTagNameNS(ns, 'body')[0];
  if (!body) throw new Error('لم يتم العثور على متن المستند داخل قالب وورد.');
  const getText = (el: Element) => Array.from(el.getElementsByTagNameNS(ns, 't')).map((node) => node.textContent || '').join('').replace(/\s+/g, ' ').trim();
  const normalizeArabicMarker = (text: string) => text
    .normalize('NFKC')
    .replace(/[\u0640\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, '')
    .trim();
  const isBodyStart = (text: string) => {
    const normalized = normalizeArabicMarker(text);
    return /مذكره|بدفاعالسيد|صحيفهدعوى|اماممحكمه|الوقائع|اسبابالطعن|الموضوع[:：]?|المدعي[:：]?|المدعىعليه/.test(normalized);
  };
  const allParagraphs = Array.from(body.getElementsByTagNameNS(ns, 'p'));
  const markerIndex = allParagraphs.findIndex((paragraph) => isBodyStart(getText(paragraph)));
  if (markerIndex < 0) throw new Error('لم أجد بداية متن القضية القديمة داخل النموذج. يجب أن يحتوي النموذج على عنوان واضح مثل «مذكرة» أو «صحيفة دعوى» أو «الموضوع:» حتى أستبدل المتن دون المساس بالدباجة.');
  const marker = allParagraphs[markerIndex];
  const contentParent = marker.parentNode;
  if (!contentParent) throw new Error('موضع متن المستند غير صالح داخل قالب Word.');
  const followingParagraphs = allParagraphs.slice(markerIndex + 1);
  const styleSources = [marker, ...followingParagraphs];
  const headingSource = styleSources.find((paragraph) => /title|heading/i.test(paragraph.getAttribute('style') || '') || /موضوع|مذكرة|الطلبات|الوقائع/.test(getText(paragraph))) || marker;
  const bodySource = styleSources.find((paragraph) => paragraph !== headingSource && getText(paragraph).length > 0) || marker;
  // Clone style samples before clearing any old body text from later paragraphs.
  const headingStyleSource = headingSource.cloneNode(true) as Element;
  const bodyStyleSource = bodySource.cloneNode(true) as Element;
  const siblings = Array.from(contentParent.childNodes);
  const markerSiblingIndex = siblings.indexOf(marker);
  const nextSibling = siblings[markerSiblingIndex + 1] || null;

  // Clear all old case text after the marker, including later pages and nested
  // table cells, but retain the original layout structures and paragraph settings.
  for (const paragraph of followingParagraphs) {
    if (paragraph.parentNode === contentParent) {
      paragraph.remove();
    } else {
      const pPr = Array.from(paragraph.children).find((child) => child.localName === 'pPr');
      while (paragraph.firstChild) paragraph.removeChild(paragraph.firstChild);
      if (pPr) paragraph.appendChild(pPr.cloneNode(true));
    }
  }
  marker.remove();

  const createParagraph = (templateParagraph: Element, rawLine: string) => {
    const paragraph = xmlDoc.createElementNS(ns, 'w:p');
    const pPr = Array.from(templateParagraph.children).find((child) => child.localName === 'pPr');
    if (pPr) paragraph.appendChild(pPr.cloneNode(true));
    const sourceRun = Array.from(templateParagraph.getElementsByTagNameNS(ns, 'r')).find((run) => run.getElementsByTagNameNS(ns, 't').length > 0);
    const run = xmlDoc.createElementNS(ns, 'w:r');
    const rPr = sourceRun ? Array.from(sourceRun.children).find((child) => child.localName === 'rPr') : null;
    if (rPr) run.appendChild(rPr.cloneNode(true));
    const textNode = xmlDoc.createElementNS(ns, 'w:t');
    textNode.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    textNode.textContent = rawLine;
    run.appendChild(textNode);
    paragraph.appendChild(run);
    return paragraph;
  };

  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const newParagraphs = lines.map((line) => createParagraph(
    /^(الموضوع|مذكرة|الوقائع|الدفاع|الدفوع|أولاً|ثانياً|ثالثاً|رابعاً|الطلبات|بناءً عليه|لذلك|أسباب الطعن|أمام محكمة)/.test(line.trim()) ? headingStyleSource : bodyStyleSource,
    line,
  ));
  for (const paragraph of newParagraphs) contentParent.insertBefore(paragraph, nextSibling && nextSibling.parentNode === contentParent ? nextSibling : null);

  // Force A4 portrait while retaining original margins, headers, footers,
  // page borders, logos, tables and side layout.
  for (const section of Array.from(body.getElementsByTagNameNS(ns, 'sectPr'))) {
    let pageSize = Array.from(section.children).find((child) => child.localName === 'pgSz');
    if (!pageSize) {
      pageSize = xmlDoc.createElementNS(ns, 'w:pgSz');
      section.insertBefore(pageSize, section.firstChild);
    }
    pageSize.setAttributeNS(ns, 'w:w', '11906');
    pageSize.setAttributeNS(ns, 'w:h', '16838');
    pageSize.setAttributeNS(ns, 'w:orient', 'portrait');
  }
  const serialized = new XMLSerializer().serializeToString(xmlDoc);
  if (!serialized || !serialized.includes('document')) throw new Error('تعذر إعادة إنشاء محتوى مستند وورد.');
  return serialized;
}
async function makeTemplateDocxBlob(content: string, templateBlob: Blob): Promise<Blob> {
  const zip = await JSZip.loadAsync(templateBlob);
  const documentEntry = zip.file('word/document.xml');
  if (!documentEntry) throw new Error('قالب وورد لا يحتوي على ملف document.xml صالح.');
  const originalXml = await documentEntry.async('string');
  const updatedXml = replaceDocxBodyXml(originalXml, content);
  zip.file('word/document.xml', updatedXml);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function htmlToWordParagraphs(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html || '<p></p>', 'text/html');
  const blocks = Array.from(doc.body.querySelectorAll('p,h1,h2,h3,div,li,blockquote,table,hr')).filter((block) => !block.closest('table') || block.tagName.toLowerCase() === 'table');
  const sourceBlocks = blocks.length ? blocks : [doc.body];
  return sourceBlocks.map((block) => {
    const blockTag = block.tagName.toLowerCase();
    if (blockTag === 'hr') return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="64748B"/></w:pBdr></w:pPr></w:p>';
    if (blockTag === 'table') {
      const rows = Array.from(block.querySelectorAll('tr')).map((row) => {
        const cells = Array.from(row.children).filter((cell) => ['TD','TH'].includes(cell.tagName)).map((cell) => {
          const isHeader = cell.tagName === 'TH';
          const cellText = xmlEscape((cell.textContent || '').trim());
          return '<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/><w:tcBorders><w:top w:val="single" w:sz="6" w:color="475569"/><w:left w:val="single" w:sz="6" w:color="475569"/><w:bottom w:val="single" w:sz="6" w:color="475569"/><w:right w:val="single" w:sz="6" w:color="475569"/></w:tcBorders>' + (isHeader ? '<w:shd w:fill="E2E8F0"/>' : '') + '</w:tcPr><w:p><w:pPr><w:bidi/><w:jc w:val="right"/></w:pPr><w:r><w:rPr>' + (isHeader ? '<w:b/><w:bCs/>' : '') + '<w:rFonts w:ascii="Traditional Arabic" w:hAnsi="Traditional Arabic" w:cs="Traditional Arabic"/></w:rPr><w:t xml:space="preserve">' + cellText + '</w:t></w:r></w:p></w:tc>';
        }).join('');
        return '<w:tr>' + cells + '</w:tr>';
      }).join('');
      return '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="single" w:sz="6" w:color="475569"/><w:left w:val="single" w:sz="6" w:color="475569"/><w:bottom w:val="single" w:sz="6" w:color="475569"/><w:right w:val="single" w:sz="6" w:color="475569"/><w:insideH w:val="single" w:sz="4" w:color="94A3B8"/><w:insideV w:val="single" w:sz="4" w:color="94A3B8"/></w:tblBorders></w:tblPr>' + rows + '</w:tbl>';
    }
    const runs: string[] = [];
    const walk = (node: Node, bold = false, italic = false) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.textContent || '';
        if (!value) return;
        runs.push(`<w:r><w:rPr>${bold ? '<w:b/><w:bCs/>' : ''}${italic ? '<w:i/><w:iCs/>' : ''}<w:rFonts w:ascii="Traditional Arabic" w:hAnsi="Traditional Arabic" w:cs="Traditional Arabic"/></w:rPr><w:t xml:space="preserve">${xmlEscape(value.replace(/\\s+/g, ' '))}</w:t></w:r>`);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as Element;
      const tag = element.tagName.toLowerCase();
      Array.from(element.childNodes).forEach((child) => walk(child, bold || tag === 'b' || tag === 'strong', italic || tag === 'i' || tag === 'em'));
    };
    Array.from(block.childNodes).forEach((child) => walk(child));
    if (!(block.textContent || '').trim()) return '';
    const tag = block.tagName.toLowerCase();
    const heading = /^h[1-3]$/.test(tag);
    const listIndent = tag === 'li' ? '<w:ind w:right="360"/>' : '';
    const listParent = block.parentElement;
    const listMarker = tag !== 'li' ? '' : listParent?.tagName.toLowerCase() === 'ol'
      ? `${Array.from(listParent.children).indexOf(block) + 1}. `
      : '• ';
    const markerRun = listMarker ? `<w:r><w:rPr><w:rFonts w:ascii="Traditional Arabic" w:hAnsi="Traditional Arabic" w:cs="Traditional Arabic"/></w:rPr><w:t xml:space="preserve">${xmlEscape(listMarker)}</w:t></w:r>` : '';
    const shape = block.getAttribute('data-legal-shape') || '';
    const shapeBorder = shape === 'box' || shape === 'note'
      ? '<w:pBdr><w:top w:val="single" w:sz="8" w:space="6" w:color="64748B"/><w:left w:val="single" w:sz="8" w:space="6" w:color="64748B"/><w:bottom w:val="single" w:sz="8" w:space="6" w:color="64748B"/><w:right w:val="single" w:sz="8" w:space="6" w:color="64748B"/></w:pBdr>'
      : shape === 'line' ? '<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="64748B"/></w:pBdr>' : '';
    return `<w:p><w:pPr><w:bidi/><w:jc w:val="${heading ? 'center' : 'both'}"/><w:spacing w:after="180" w:line="360" w:lineRule="auto"/>${listIndent}${shapeBorder}${heading ? '<w:keepNext/>' : ''}</w:pPr>${markerRun}${runs.join('')}</w:p>`;
  }).filter(Boolean).join('') || '<w:p><w:pPr><w:bidi/><w:jc w:val="both"/></w:pPr></w:p>';
}

/** Export editor HTML as a real Office Open XML .docx file. */
export async function exportRichLegalDocToWord(html: string, baseTitle = 'مستند_قانوني', templateBlob?: Blob): Promise<void> {
  if (!html?.trim()) return;
  if (templateBlob) {
    try {
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      const contentBlocks = Array.from(parsed.body.querySelectorAll('p,h1,h2,h3,h4,li,blockquote')).filter((node) => !node.closest('table'));
      const content = (contentBlocks.length
        ? contentBlocks.map((node) => (node.textContent || '').trim())
        : Array.from(parsed.body.children).map((node) => (node.textContent || '').trim())
      ).filter(Boolean).join('\n');
      const blob = await makeTemplateDocxBlob(content || (parsed.body.innerText || parsed.body.textContent || ''), templateBlob);
      const cleanTitle = baseTitle.replace(/[\\\\/:*?\"<>|]/g, '_').slice(0, 90) || 'مستند_قانوني';
      downloadBlob(blob, `${cleanTitle}_مطابق_للقالب_${Date.now()}.docx`);
    } catch (error) {
      console.error('Original Word template export failed:', error);
      window.alert('تعذر إنشاء المستند من القالب الأصلي. لم يتم تنزيل ملف بتنسيق بديل حتى لا تفقد الدباجة أو اللوجو أو الهوامش.');
    }
    return;
  }
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`);
  zip.folder('_rels')!.file('.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.folder('word')!.file('document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${htmlToWordParagraphs(html)}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  zip.folder('word')!.file('styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Traditional Arabic" w:hAnsi="Traditional Arabic" w:cs="Traditional Arabic"/><w:sz w:val="32"/><w:szCs w:val="32"/><w:rtl/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:bidi/><w:jc w:val="both"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`);
  zip.folder('word')!.folder('_rels')!.file('document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  const cleanTitle = baseTitle.replace(/[\\\\/:*?"<>|]/g, '_').slice(0, 90) || 'مستند_قانوني';
  downloadBlob(blob, `${cleanTitle}_${Date.now()}.docx`);
}

/** Exports using a stored original .docx template when available; otherwise uses the legacy generic .doc export. */
export async function exportLegalDocToWord(content: string, baseTitle = 'صياغة_قضائية', options: LegalWordExportOptions = {}): Promise<void> {
  if (!content?.trim()) return;
  const cleanTitle = baseTitle.replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) || 'صياغة_قضائية';
  const userId = options.userId;
  if (options.templateBlob) {
    try {
      const blob = await makeTemplateDocxBlob(content, options.templateBlob);
      downloadBlob(blob, cleanTitle + '_مطابق_للقالب_' + Date.now() + '.docx');
    } catch (error) {
      console.error('Uploaded Word template export failed:', error);
      window.alert('تعذر تطبيق ملف Word الاسترشادي المرفق. لم يتم تنزيل مستند عادي بديل حتى لا تفقد الإطار أو الشعار أو الهوامش.');
    }
    return;
  }
  if (userId && options.templateMode !== undefined) {
    try {
      let template: LegalDocTemplate | null = null;
      if (options.templateMode === 'manual' && options.templateId) {
        template = await getLegalDocTemplate(options.templateId, userId);
      } else if (options.templateMode === 'manual' && !options.templateId) {
        window.alert('اختَر قالب وورد من القائمة أولًا، أو غيّر الاختيار إلى التنسيق التلقائي.');
        return;
      } else if (options.templateMode === 'auto') {
        const templates = await getLegalDocTemplates(userId);
        const inferred = classifyLegalDocument(cleanTitle, `${content.slice(0, 12000)}\n${options.facts || ''}`);
        template = chooseBestLegalDocTemplate(templates, {
          courtType: options.courtType || inferred.courtType,
          workType: options.workType || inferred.workType,
          facts: `${content.slice(0, 12000)}\n${options.facts || ''}`,
        });
        // In automatic mode, a saved template should not be silently ignored just because
        // metadata scoring found no exact match (e.g. "مذكرة مدني" vs "مذكرة بدفاع").
        if (!template && templates.length) template = templates[0];
      }
      if (template) {
        const blob = await makeTemplateDocxBlob(content, template.blob);
        downloadBlob(blob, `${cleanTitle}_${Date.now()}.docx`);
        return;
      }
      window.alert(options.templateMode === 'manual'
        ? 'تعذر العثور على القالب المختار أو لا يوجد قالب محفوظ صالح. لم يتم تنزيل مستند عام بدلًا منه.'
        : 'لم يتم العثور على قالب Word محفوظ لهذا الحساب. احفظ قالبًا أولًا ثم أعد التصدير.');
      return;
    } catch (error) {
      console.error('Template-based Word export failed:', error);
      window.alert('فشل تطبيق قالب Word الأصلي، لذلك أوقفنا التصدير بدلًا من تنزيل مستند عادي لا يطابق القالب.');
      return;
    }
  }
  downloadBlob(makeGenericWordBlob(content), `${cleanTitle}_${Date.now()}.doc`);
}
