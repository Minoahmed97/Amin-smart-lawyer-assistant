import JSZip from 'jszip';
import { chooseBestLegalDocTemplate, classifyLegalDocument, getLegalDocTemplate, getLegalDocTemplates, type LegalDocTemplate } from './legalTemplateService.ts';

export interface LegalWordExportOptions {
  userId?: string;
  officeName?: string;
  pageMarginCm?: number;
  templateMode?: 'auto' | 'manual';
  templateId?: string;
  courtType?: string;
  workType?: string;
  facts?: string;
  caseTitle?: string;
  caseNumber?: string;
  sessionDate?: string;
  clientName?: string;
  clientRole?: string;
  opponentName?: string;
  sidebarSubject?: string;
  sidebarSession?: string;
  sidebarRole?: string;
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
  const trimmed = line.replace(/<\/?(?:strong|b|em|i|u|s)>/gi, '').trim();
  return !!trimmed && trimmed.length < 80 && /^(الموضوع|مذكرة|الوقائع|الدفاع|الدفوع|أولاً|ثانياً|ثالثاً|رابعاً|الطلبات|بناءً عليه|لذلك|أسباب الطعن|الطلبات الختامية|أمام محكمة)/.test(trimmed);
}
function normalizeTemplateText(value: string): string {
  return value.replace(/[\u064B-\u065F\u0670]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/[ـ\s:：،,؛;|.\-–—]+/g, ' ').trim().toLowerCase();
}
function classifyTemplateLine(line: string): string {
  // Formatting tags are transport-only; ignore them when classifying legal paragraphs.
  const plainLine = line.replace(/<\/?(?:strong|b|em|i|u|s)>/gi, '');
  const headingMarker = /^#{1,3}\s*/.test(plainLine.trim());
  const value = plainLine.trim().replace(/^#{1,3}\s*/, '').replace(/^(?:\*\*|__|\*)/, '').replace(/(?:\*\*|__|\*)$/, '');
  if (!value) return 'BODY';
  if (headingMarker) return 'HEADING';
  const compact = normalizeTemplateText(value);
  if (/^ضد$/.test(compact)) return 'SEPARATOR';
  if (/^(مذكر|صحيف|امام محكم)/.test(compact)) return 'TITLE';
  if (/^(انه|إنه|أنه)\s+فى\s+يوم|^(انه|إنه|أنه)\s+في\s+يوم/.test(value)) return 'DATE';
  if (/^تحية\s+طيبة/.test(value)) return 'GREET';
  if (/^(السيد\s+المستشار|السيد\s*\/\s*رئيس|السيدة\s*\/\s*رئيس)/.test(value)) return 'RECIPIENT';
  if (/^(مقدمة\s+لسيادتكم|مقدم(?:ة)?\s+لسيادتكم|بدفاع\s+السيد|بدفاع\s+السيدة)/.test(value) || /^(مقدمه|بدفاع)\s+(السيد|السيده|السيدة)/.test(compact)) return 'PARTY';
  if (/^(في|فى)\s+الدعوى\s+رقم|^الدعوى\s+رقم|^رقم\s+الدعوى|^جلسة\s|المحدد\s+لنظرها/.test(value)) return 'CASE_META';
  if (/^(وكيل\s|المحام[ىي]\b)/.test(value)) return 'SIGNATURE';
  if (/^(وتفضلوا|ولأجل العلم|ولا\s+جل\s+العلم|والله\s+الموفق)/.test(value)) return 'CLOSING';
  if (/^(أولاً|أولًا|اولا|ثانياً|ثانيًا|ثانيا|ثالثاً|ثالثًا|ثالثا|رابعاً|رابعًا|رابعا|خامساً|خامسًا|خامسا|سادساً|سادسًا|سادسا|سابعاً|سابعًا|سابعا)\s*[:：\-]/.test(value) && /(الحكم|يلتمس|أحقية|إلزام|قبول الدعوى|رفض الدعوى|بأن يؤدي|بأن تقوم)/.test(value)) return 'REQUEST';
  if (/^[-•]\s|^[0-9٠-٩]+\s*[-.)ـ]/.test(value)) return 'LIST';
  if (/^(الطلبات|الطلبات الختامية|الموضوع|الوقائع|الدفاع|الدفوع|بناءً?\s+على\s+طلب|بناءً?\s+عليه|لذلك|محضر\s+إعلان|محضر\s+اعلان|أوجه\s+الدفاع|أسباب\s+الطعن|أولاً|أولًا|اولا|ثانياً|ثانيًا|ثانيا|ثالثاً|ثالثًا|ثالثا|رابعاً|رابعًا|رابعا|خامساً|خامسًا|خامسا|سادساً|سادسًا|سادسا|سابعاً|سابعًا|سابعا)/.test(value) || /^(الطلبات|الوقائع|الدفاع|الدفوع|الموضوع|اوجه الدفاع|اسباب الطعن|اولاً|ثانياً|ثالثاً|رابعاً|خامساً|سادساً|سابعاً)/.test(compact)) return 'HEADING';
  if (/^(مذكرة|صحيفة\s+(دعوى|استئناف|طعن)|أمام\s+محكمة)/.test(value)) return 'TITLE';
  if (/^(وأتشرف|واتشرف|أتشرف|اتشرف|نعرض\s+على|نتشرف\s+بعرض)/.test(value)) return 'INTRO';
  return 'BODY';
}
function clearHiddenRunFormatting(rPr: Element): void {
  // Remove hidden flags and inherited character spacing from the template sample run.
  Array.from(rPr.children)
    .filter((element) => ['vanish', 'webHidden', 'spacing'].includes(element.localName))
    .forEach((element) => element.remove());

  // Force complex-script shaping so Arabic letters remain connected across Word runs.
  if (!rPr.getElementsByTagNameNS(rPr.namespaceURI, 'rtl').length) {
    rPr.appendChild(rPr.ownerDocument!.createElementNS(rPr.namespaceURI, 'w:rtl'));
  }
  let fonts = Array.from(rPr.children).find((element) => element.localName === 'rFonts') as Element | undefined;
  if (!fonts) {
    fonts = rPr.ownerDocument!.createElementNS(rPr.namespaceURI, 'w:rFonts');
    rPr.insertBefore(fonts, rPr.firstChild);
  }
  if (!fonts.getAttributeNS(rPr.namespaceURI, 'cs')) {
    const complexFont = fonts.getAttributeNS(rPr.namespaceURI, 'hAnsi') || fonts.getAttributeNS(rPr.namespaceURI, 'ascii') || 'Traditional Arabic';
    fonts.setAttributeNS(rPr.namespaceURI, 'w:cs', complexFont);
  }
}

function addRunFormatting(rPr: Element, format: 'bold' | 'underline' | 'italic' | 'strike', xmlDoc: XMLDocument, ns: string) {
  const elementName = format === 'bold' ? 'b' : format === 'italic' ? 'i' : format === 'underline' ? 'u' : 'strike';
  if (rPr.getElementsByTagNameNS(ns, elementName).length) return;
  const element = xmlDoc.createElementNS(ns, 'w:' + elementName);
  if (format === 'underline') element.setAttributeNS(ns, 'w:val', 'single');
  rPr.appendChild(element);
  if (format === 'bold' || format === 'italic') rPr.appendChild(xmlDoc.createElementNS(ns, 'w:' + elementName + 'Cs'));
}
function createTemplateParagraph(source: Element, rawLine: string, xmlDoc: XMLDocument, ns: string): Element {
  const paragraph = xmlDoc.createElementNS(ns, 'w:p');
  const pPrSource = Array.from(source.children).find((element) => element.localName === 'pPr');
  if (pPrSource) {
    const pPr = pPrSource.cloneNode(true) as Element;
    if (/^[0-9٠-٩]+\s*[-.)ـ]/.test(rawLine.replace(/<[^>]+>/g, '').trim())) {
      Array.from(pPr.children).filter((element) => element.localName === 'numPr').forEach((element) => element.remove());
    }
    paragraph.appendChild(pPr);
  }
  if (!rawLine) return paragraph;
  const sourceRun = Array.from(source.getElementsByTagNameNS(ns, 'r')).find((run) => run.getElementsByTagNameNS(ns, 't').length > 0);
  const sourceRunProperties = sourceRun ? Array.from(sourceRun.children).find((element) => element.localName === 'rPr') as Element | undefined : undefined;
  const cleanLine = rawLine.replace(/^#{1,3}\s*/, '');
  const fragment = new DOMParser().parseFromString('<div>' + cleanLine + '</div>', 'text/html').body.firstElementChild;
  const appendRun = (value: string, formats: Array<'bold' | 'italic' | 'underline' | 'strike'>) => {
    if (!value) return;
    const run = xmlDoc.createElementNS(ns, 'w:r');
    const rPr = sourceRunProperties ? sourceRunProperties.cloneNode(true) as Element : xmlDoc.createElementNS(ns, 'w:rPr');
    clearHiddenRunFormatting(rPr);
    formats.forEach((format) => addRunFormatting(rPr, format, xmlDoc, ns));
    if (rPr.childNodes.length) run.appendChild(rPr);
    const textNode = xmlDoc.createElementNS(ns, 'w:t');
    textNode.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    textNode.textContent = value;
    run.appendChild(textNode);
    paragraph.appendChild(run);
  };
  const visit = (node: Node, formats: Array<'bold' | 'italic' | 'underline' | 'strike'>) => {
    if (node.nodeType === Node.TEXT_NODE) {
      appendRun(node.textContent || '', formats);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName.toLowerCase();
    const next = formats.slice();
    if (tag === 'strong' || tag === 'b') next.push('bold');
    else if (tag === 'em' || tag === 'i') next.push('italic');
    else if (tag === 'u') next.push('underline');
    else if (tag === 's' || tag === 'del') next.push('strike');
    Array.from(node.childNodes).forEach((child) => visit(child, next));
  };
  if (fragment) Array.from(fragment.childNodes).forEach((node) => visit(node, []));
  return paragraph;
}
function replaceTokenInParagraph(paragraph: Element, token: string, replacement: string, ns: string): void {
  const isOwnedByParagraph = (node: Element) => {
    let current: Element | null = node.parentElement;
    while (current && current.localName !== 'p') current = current.parentElement;
    return current === paragraph;
  };
  const textNodes = Array.from(paragraph.getElementsByTagNameNS(ns, 't')).filter(isOwnedByParagraph);
  const fullText = textNodes.map((node) => node.textContent || '').join('');
  const matches: number[] = [];
  let searchFrom = 0;
  while (true) {
    const index = fullText.indexOf(token, searchFrom);
    if (index < 0) break;
    matches.push(index);
    searchFrom = index + token.length;
  }
  for (const matchStart of matches.reverse()) {
    const matchEnd = matchStart + token.length;
    let offset = 0;
    let startNode = -1, endNode = -1, startOffset = 0, endOffset = 0;
    for (let i = 0; i < textNodes.length; i += 1) {
      const value = textNodes[i].textContent || '';
      const nextOffset = offset + value.length;
      if (startNode < 0 && matchStart >= offset && matchStart < nextOffset) { startNode = i; startOffset = matchStart - offset; }
      if (matchEnd > offset && matchEnd <= nextOffset) { endNode = i; endOffset = matchEnd - offset; break; }
      offset = nextOffset;
    }
    if (startNode < 0 || endNode < 0) continue;
    const startValue = textNodes[startNode].textContent || '';
    const endValue = textNodes[endNode].textContent || '';
    for (let i = startNode; i <= endNode; i += 1) {
      let run = textNodes[i].parentElement;
      while (run && run.localName !== 'r') run = run.parentElement;
      const runProperties = run?.getElementsByTagNameNS(ns, 'rPr')[0];
      if (runProperties) clearHiddenRunFormatting(runProperties);
    }
    if (startNode === endNode) textNodes[startNode].textContent = startValue.slice(0, startOffset) + replacement + startValue.slice(endOffset);
    else {
      textNodes[startNode].textContent = startValue.slice(0, startOffset) + replacement;
      for (let i = startNode + 1; i < endNode; i += 1) textNodes[i].textContent = '';
      textNodes[endNode].textContent = endValue.slice(endOffset);
    }
  }
}
function replaceLegacyDocxBodyXml(documentXml: string, content: string, xmlDoc: XMLDocument, body: Element, direct: Element[], sectPr: Element | null, ns: string): string {
  const getText = (el: Element) => Array.from(el.getElementsByTagNameNS(ns, 't')).map((n) => n.textContent || '').join('').replace(/\\s+/g, ' ').trim();
  const allParagraphs = Array.from(body.getElementsByTagNameNS(ns, 'p')).filter((paragraph) => {
    if (paragraph.closest('body') !== body) return false;
    let ancestor = paragraph.parentElement;
    while (ancestor && ancestor !== body) {
      if (ancestor.localName === 'txbxContent') return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
  const isFixedLetterhead = (value: string) => /بسم\\s+الله|إن\\s+الحكم\\s+إلا\\s+لله|مكتب\\s+.{0,50}محام|المحامي\\s*[:：]|ميدان\\s+السيد\\s+البدوي|طنطا/.test(value);
  const isDocumentBodyStart = (value: string) => /مذكرة\\s*(?:بدفاع|دفاع)?|صحيفة\\s+(?:دعوى|استئناف|طعن)|أمام\\s+محكمة|الوقائع|أسباب\\s+الطعن|المدعي\\s*[:：]|المدعى\\s+عليه|المعلن\\s+إليه|الموضوع\\s*[:：]|إنه\\s+في\\s+يوم|انه\\s+في\\s+يوم|محضر\\s+إعلان|محضر\\s+اعلان|إنذار\\s+رسمي|طلبات\\s+المدعي|بناءً?\\s+عليه|لذلك|تظلم\\s+من|بناءً?\\s+على\\s+طلب/.test(value);
  const target = allParagraphs.find((paragraph) => isDocumentBodyStart(getText(paragraph)) && !paragraph.getElementsByTagNameNS(ns, 'drawing').length && !paragraph.getElementsByTagNameNS(ns, 'pict').length)
    || allParagraphs.find((paragraph) => {
      const value = getText(paragraph);
      return value.length > 0 && !isFixedLetterhead(value) && !paragraph.getElementsByTagNameNS(ns, 'drawing').length && !paragraph.getElementsByTagNameNS(ns, 'pict').length;
    });
  if (!target) throw new Error('لم أستطع تحديد بداية متن القالب بأمان؛ لم يتم تنزيل الملف حتى لا يتلف تصميمه.');

  const headingSource = allParagraphs.find((paragraph) => paragraph !== target && isHeadingLike(getText(paragraph), paragraph)) || target;
  const bodySource = allParagraphs.find((paragraph) => paragraph !== target && getText(paragraph).length > 0 && !isHeadingLike(getText(paragraph), paragraph) && !paragraph.getElementsByTagNameNS(ns, 'drawing').length && !paragraph.getElementsByTagNameNS(ns, 'pict').length) || target;
  const lines = content.replace(/\\r\\n?/g, '\\n').split('\\n');
  if (!lines.some((line) => line.trim())) throw new Error('المحتوى الجديد فارغ.');

  const parent = target.parentNode;
  if (!parent) throw new Error('تعذر تحديد موضع متن المستند داخل القالب.');
  const created = lines.map((line) => createTemplateParagraph(isGeneratedHeading(line) ? headingSource : bodySource, line, xmlDoc, ns));
  created.forEach((paragraph) => parent.insertBefore(paragraph, target));

  const hasFloatingLayout = (node: Node): boolean => {
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const element = node as Element;
    return element.getElementsByTagNameNS(ns, 'drawing').length > 0 ||
      element.getElementsByTagNameNS(ns, 'pict').length > 0 ||
      element.getElementsByTagNameNS(ns, 'txbxContent').length > 0;
  };
  const clearTextOutsideShapes = (element: Element) => {
    Array.from(element.getElementsByTagNameNS(ns, 't')).forEach((textNode) => {
      let owner: Element | null = textNode.parentElement;
      let insideShape = false;
      while (owner && owner !== element) {
        if (['drawing', 'pict', 'txbxContent'].includes(owner.localName)) { insideShape = true; break; }
        owner = owner.parentElement;
      }
      if (!insideShape) textNode.textContent = '';
    });
  };
  const removeOrKeep = (node: Node, owner: Node) => {
    if (node.nodeType === Node.ELEMENT_NODE && (node as Element).localName === 'sectPr') return;
    if (hasFloatingLayout(node)) clearTextOutsideShapes(node as Element);
    else owner.removeChild(node);
  };

  // Clear the old body from the anchor forward, but preserve floating Word
  // drawings/text boxes wherever they occur (letterhead, sidebars, office panels).
  // When the body sits in one table cell, sibling cells are never touched.
  let branch: Node = target;
  let owner = branch.parentNode;
  while (owner) {
    let sibling = branch.nextSibling;
    while (sibling) {
      const next = sibling.nextSibling;
      if (owner === body && sibling === sectPr) break;
      if (owner.nodeType === Node.ELEMENT_NODE && (owner as Element).localName === 'tr') {
        // Other cells in the same row are independent page furniture.
        break;
      }
      removeOrKeep(sibling, owner);
      sibling = next;
    }
    if (owner === body) break;
    branch = owner;
    owner = branch.parentNode;
  }
  if (target.parentNode) target.parentNode.removeChild(target);

  // A template may mix final body text and a floating sidebar in the same
  // paragraph. Keep the floating objects and their textbox text, not the old
  // ordinary paragraph text.
  const serialized = new XMLSerializer().serializeToString(xmlDoc);
  if (!serialized || !serialized.includes('document')) throw new Error('تعذر إعادة إنشاء محتوى مستند وورد.');
  if (!created.some((paragraph) => paragraph.parentNode)) throw new Error('لم يتم إدراج المحتوى الجديد في القالب؛ أوقف التصدير.');
  const outputDoc = new DOMParser().parseFromString(serialized, 'application/xml');
  const outputBody = outputDoc.getElementsByTagNameNS(ns, 'body')[0];
  const outputText = Array.from(outputBody?.getElementsByTagNameNS(ns, 't') || []).map((node) => node.textContent || '').join('');
  const newPlainText = content.replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim();
  if (!outputText.trim() || !newPlainText) throw new Error('تعذر التحقق من المتن الجديد داخل ملف Word.');
  return serialized;
}
function createTemplatePageBreak(xmlDoc: XMLDocument, ns: string): Element {
  const paragraph = xmlDoc.createElementNS(ns, 'w:p');
  const run = xmlDoc.createElementNS(ns, 'w:r');
  const br = xmlDoc.createElementNS(ns, 'w:br');
  br.setAttribute('w:type', 'page');
  run.appendChild(br);
  paragraph.appendChild(run);
  return paragraph;
}
const serializedMarkerKinds = () => ['TITLE','RECIPIENT','PARTY','SEPARATOR','CASE_META','GREET','DATE','HEADING','BODY','LIST','REQUEST','CLOSING','SIGNATURE','INTRO'];
function setTemplateParagraphTextInPlace(paragraph: Element, value: string, xmlDoc: XMLDocument, ns: string): void {
  const isInsideFixedShape = (node: Element): boolean => {
    let owner: Element | null = node.parentElement;
    while (owner && owner !== paragraph) {
      if (['txbxContent', 'drawing', 'pict'].includes(owner.localName)) return true;
      owner = owner.parentElement;
    }
    return false;
  };
  const textNodes = Array.from(paragraph.getElementsByTagNameNS(ns, 't')).filter((node) => !isInsideFixedShape(node));
  if (!textNodes.length) throw new Error('تعذر العثور على نص قابل للاستبدال داخل إحدى فقرات المتن الأصلية.');
  const lines = value.split('\n').map((line) => {
    if (line.trim() === '[[AMIN_PAGE_BREAK]]') return line.trim();
    const parsed = new DOMParser().parseFromString('<div>' + line + '</div>', 'text/html');
    return (parsed.body.textContent || '').replace(/^#{1,3}\s*/, '');
  });
  const first = textNodes[0];
  first.textContent = lines[0] === '[[AMIN_PAGE_BREAK]]' ? '' : (lines[0] || '');
  if ((lines[0] || '').startsWith(' ') || (lines[0] || '').endsWith(' ')) {
    first.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  }
  textNodes.slice(1).forEach((node) => { node.textContent = ''; });
  if (lines.length <= 1) {
    if (lines[0] === '[[AMIN_PAGE_BREAK]]') {
      let pageRun = first.parentElement;
      while (pageRun && pageRun.localName !== 'r' && pageRun !== paragraph) pageRun = pageRun.parentElement;
      if (!pageRun || pageRun === paragraph) throw new Error('تعذر الحفاظ على تنسيق فقرة Word أثناء إدراج فاصل الصفحة.');
      const pageBreak = xmlDoc.createElementNS(ns, 'w:br');
      pageBreak.setAttribute('w:type', 'page');
      pageRun.insertBefore(pageBreak, first);
    }
    return;
  }
  let run = first.parentElement;
  while (run && run.localName !== 'r' && run !== paragraph) run = run.parentElement;
  if (!run || run === paragraph) throw new Error('تعذر الحفاظ على تنسيق فقرة Word أثناء استبدال النص.');
  let insertionPoint: Node | null = first.nextSibling;
  lines.slice(1).forEach((line) => {
    const br = xmlDoc.createElementNS(ns, 'w:br');
    if (line === '[[AMIN_PAGE_BREAK]]') br.setAttribute('w:type', 'page');
    const text = xmlDoc.createElementNS(ns, 'w:t');
    text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    text.textContent = line === '[[AMIN_PAGE_BREAK]]' ? '' : line;
    run!.insertBefore(br, insertionPoint);
    run!.insertBefore(text, insertionPoint);
  });
}

function replaceDocxBodyXml(documentXml: string, content: string, _templateId: string, options: LegalWordExportOptions): string {
  const xmlDoc = new DOMParser().parseFromString(documentXml, 'application/xml');
  if (xmlDoc.getElementsByTagName('parsererror').length) throw new Error('ملف وورد القالب يحتوي على XML غير صالح.');
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const body = xmlDoc.getElementsByTagNameNS(ns, 'body')[0];
  if (!body) throw new Error('لم يتم العثور على متن المستند داخل قالب وورد.');

  const isOutsideTextBox = (element: Element, boundary: Element) => {
    let owner: Element | null = element.parentElement;
    while (owner && owner !== boundary) {
      if (owner.localName === 'txbxContent') return false;
      owner = owner.parentElement;
    }
    return true;
  };
  const paragraphText = (paragraph: Element) => Array.from(paragraph.getElementsByTagNameNS(ns, 't'))
    .filter((node) => {
      let owner: Element | null = node.parentElement;
      while (owner && owner !== paragraph) {
        if (['txbxContent', 'drawing', 'pict'].includes(owner.localName)) return false;
        owner = owner.parentElement;
      }
      return true;
    }).map((node) => node.textContent || '').join('').trim();

  const paragraphs = Array.from(body.getElementsByTagNameNS(ns, 'p')).filter((paragraph) => isOutsideTextBox(paragraph, body));
  const startMarker = paragraphs.find((paragraph) => paragraphText(paragraph) === '[[AMIN_BODY_START]]');
  const endMarker = paragraphs.find((paragraph) => paragraphText(paragraph) === '[[AMIN_BODY_END]]');
  if (!startMarker || !endMarker || !startMarker.parentNode || startMarker.parentNode !== endMarker.parentNode) {
    throw new Error('لم يتم تحديد حدود المتن داخل القالب الأصلي بأمان. لم يتم تغيير المستند.');
  }
  const parent = startMarker.parentNode;
  const siblings = Array.from(parent.childNodes);
  const startIndex = siblings.indexOf(startMarker);
  const endIndex = siblings.indexOf(endMarker);
  if (startIndex < 0 || endIndex <= startIndex) throw new Error('حدود المتن في قالب Word غير صحيحة.');

  const markerPattern = /^\[\[AMIN_(?:BODY_START|BODY_END|STYLE_[A-Z_]+)\]\]$/;
  const originals = siblings.slice(startIndex + 1, endIndex).filter((node): node is Element => {
    if (node.nodeType !== Node.ELEMENT_NODE || (node as Element).localName !== 'p') return false;
    const value = paragraphText(node as Element);
    return Boolean(value) && !markerPattern.test(value);
  });
  const lines = content.replace(/\r\n?/g, '\n').split('\n').map((line) => {
    const parsed = new DOMParser().parseFromString('<div>' + line + '</div>', 'text/html');
    return (parsed.body.textContent || '').replace(/^#{1,3}\s*/, '').trim();
  }).filter(Boolean);
  if (!lines.length) throw new Error('المحتوى الجديد فارغ.');
  if (!originals.length) throw new Error('لا توجد فقرات أصلية يمكن مطابقتها؛ أوقفنا التصدير حفاظًا على القالب.');

  const normalize = (value: string) => value
    .replace(/[ًٌٍَُِّْـٰ]/g, '')
    .replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
  const similarity = (left: string, right: string) => {
    const a = normalize(left).split(/\s+/).filter(Boolean);
    const b = normalize(right).split(/\s+/).filter(Boolean);
    if (!a.length || !b.length) return 0;
    const counts = new Map<string, number>();
    a.forEach((word) => counts.set(word, (counts.get(word) || 0) + 1));
    let overlap = 0;
    b.forEach((word) => {
      const count = counts.get(word) || 0;
      if (count > 0) { overlap += 1; counts.set(word, count - 1); }
    });
    return (2 * overlap) / (a.length + b.length);
  };
  const replaceParagraphTextPreservingRuns = (paragraph: Element, value: string, includeTextBox = false) => {
    const textNodes = Array.from(paragraph.getElementsByTagNameNS(ns, 't')).filter((node) => {
      let owner: Element | null = node.parentElement;
      while (owner && owner !== paragraph) {
        if (['drawing', 'pict'].includes(owner.localName)) return false;
        if (owner.localName === 'txbxContent' && !includeTextBox) return false;
        owner = owner.parentElement;
      }
      return true;
    });
    if (!textNodes.length) return false;
    const weights = textNodes.map((node) => Math.max(1, (node.textContent || '').length));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    let offset = 0;
    textNodes.forEach((node, index) => {
      const remaining = value.length - offset;
      const chars = index === textNodes.length - 1
        ? remaining
        : Math.min(remaining, Math.round(value.length * weights[index] / total));
      node.textContent = value.slice(offset, offset + Math.max(0, chars));
      if (node.textContent?.startsWith(' ') || node.textContent?.endsWith(' ')) {
        node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      }
      offset += Math.max(0, chars);
    });
    return true;
  };

  // Align in document order. Confident matches update the original paragraph
  // in place; unmatched new paragraphs are inserted later with an original
  // paragraph style, rather than being silently discarded.
  let cursor = 0;
  let matched = 0;
  const unmatched: Array<{ line: string; lineIndex: number }> = [];
  const matchedLines: Array<{ lineIndex: number; paragraph: Element }> = [];
  const used = new Set<number>();
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    let bestIndex = -1;
    let bestScore = 0;
    let secondScore = 0;
    for (let index = cursor; index < originals.length; index += 1) {
      if (used.has(index)) continue;
      const score = similarity(paragraphText(originals[index]), line);
      if (score > bestScore) { secondScore = bestScore; bestScore = score; bestIndex = index; }
      else if (score > secondScore) secondScore = score;
    }
    if (bestIndex < 0 || bestScore < 0.38 || (bestScore - secondScore < 0.035 && bestScore < 0.62)) {
      unmatched.push({ line, lineIndex });
      continue;
    }
    if (replaceParagraphTextPreservingRuns(originals[bestIndex], line)) {
      used.add(bestIndex);
      cursor = bestIndex + 1;
      matchedLines.push({ lineIndex, paragraph: originals[bestIndex] });
      matched += 1;
    } else {
      unmatched.push({ line, lineIndex });
    }
  }
  if (!matched) throw new Error('لم نعثر على موضع أصلي واحد على الأقل يمكن مطابقته بأمان؛ أوقفنا التصدير حتى لا يتحول القالب إلى مستند جديد ملصق داخله.');

  // Remove unused sample paragraphs from the replaceable body range so facts
  // from the previous case cannot remain in the exported document.
  originals.forEach((paragraph, index) => {
    if (!used.has(index)) paragraph.parentNode?.removeChild(paragraph);
  });

  // Every unmatched new paragraph is retained. Insert it before the next
  // confidently matched paragraph (or before the body end marker), using the
  // matching Word style sample captured by prepareDocxTemplateBlob.
  const styleSources = new Map<string, Element>();
  Array.from(parent.children).forEach((child) => {
    const marker = paragraphText(child).match(/^\[\[AMIN_STYLE_([A-Z_]+)\]\]$/);
    if (marker) styleSources.set(marker[1], child);
  });
  unmatched.forEach(({ line, lineIndex }) => {
    const kind = classifyTemplateLine(line);
    const styleSource = styleSources.get(kind) || styleSources.get('BODY') || originals[0];
    if (!styleSource) throw new Error('تعذر العثور على نمط Word أصلي لإدراج فقرة جديدة بأمان.');
    const paragraph = createTemplateParagraph(styleSource, line, xmlDoc, ns);
    const nextMatched = matchedLines.find((item) => item.lineIndex > lineIndex)?.paragraph;
    parent.insertBefore(paragraph, nextMatched || endMarker);
  });

  const sidebarValues: Array<[string, string]> = [
    ['[[AMIN_SIDEBAR_SUBJECT]]', [options.sidebarSubject || options.caseTitle || options.workType || '', options.caseNumber ? 'رقم ' + options.caseNumber : ''].filter(Boolean).join(' — ').slice(0, 90)],
    ['[[AMIN_SIDEBAR_SESSION]]', options.sidebarSession ? (/جلسة/.test(options.sidebarSession) ? options.sidebarSession : 'جلسة ' + options.sidebarSession) : options.sessionDate ? 'جلسة ' + options.sessionDate : ''],
    ['[[AMIN_SIDEBAR_ROLE]]', options.sidebarRole ? (/وكيل/.test(options.sidebarRole) ? options.sidebarRole : 'وكيل ' + options.sidebarRole) : options.clientRole ? 'وكيل ' + options.clientRole : ''],
  ];
  const replaceToken = (paragraph: Element, token: string, value: string) => {
    if (!value) return;
    const nodes = Array.from(paragraph.getElementsByTagNameNS(ns, 't'));
    const full = nodes.map((node) => node.textContent || '').join('');
    const at = full.indexOf(token);
    if (at < 0) return;
    let offset = 0;
    let first = -1;
    let last = -1;
    let firstOffset = 0;
    let lastOffset = 0;
    for (let index = 0; index < nodes.length; index += 1) {
      const length = (nodes[index].textContent || '').length;
      if (first < 0 && at >= offset && at < offset + length) { first = index; firstOffset = at - offset; }
      if (at + token.length > offset && at + token.length <= offset + length) { last = index; lastOffset = at + token.length - offset; break; }
      offset += length;
    }
    if (first < 0 || last < 0) return;
    const firstText = nodes[first].textContent || '';
    const lastText = nodes[last].textContent || '';
    if (first === last) nodes[first].textContent = firstText.slice(0, firstOffset) + value + firstText.slice(lastOffset);
    else {
      nodes[first].textContent = firstText.slice(0, firstOffset) + value;
      for (let index = first + 1; index < last; index += 1) nodes[index].textContent = '';
      nodes[last].textContent = lastText.slice(lastOffset);
    }
  };
  Array.from(xmlDoc.getElementsByTagNameNS(ns, 'p')).forEach((paragraph) => {
    sidebarValues.forEach(([token, value]) => replaceToken(paragraph, token, value));
  });

  // Text boxes are independent template regions. Keep the "الموضوع" label
  // and the following "وكيل ..." / "المحامي" labels fixed; replace only the
  // value paragraphs between them, regardless of how many lines the old value used.
  const subject = options.sidebarSubject || options.caseTitle || options.workType || '';
  Array.from(xmlDoc.getElementsByTagNameNS(ns, 'txbxContent')).forEach((box) => {
    const boxParagraphs = Array.from(box.children).filter((node) => (node as Element).localName === 'p') as Element[];
    const textOfBoxParagraph = (paragraph: Element) =>
      Array.from(paragraph.getElementsByTagNameNS(ns, 't')).map((node) => node.textContent || '').join('').trim();
    const subjectLabelIndex = boxParagraphs.findIndex((paragraph) =>
      normalize(textOfBoxParagraph(paragraph)) === normalize('الموضوع')
    );
    if (subjectLabelIndex < 0 || !subject) return;
    let valueEnd = boxParagraphs.findIndex((paragraph, index) =>
      index > subjectLabelIndex && /^(وكيل|المحام)/.test(normalize(textOfBoxParagraph(paragraph)))
    );
    if (valueEnd < 0) valueEnd = boxParagraphs.length;
    const valueParagraphs = boxParagraphs.slice(subjectLabelIndex + 1, valueEnd)
      .filter((paragraph) => textOfBoxParagraph(paragraph).length > 0);
    if (!valueParagraphs.length) return;

    const words = subject.trim().split(/\\s+/).filter(Boolean);
    const chunks: string[] = [];
    let wordCursor = 0;
    for (let index = 0; index < valueParagraphs.length; index += 1) {
      const remainingSlots = valueParagraphs.length - index;
      const remainingWords = words.length - wordCursor;
      const targetWords = Math.ceil(remainingWords / remainingSlots);
      chunks.push(words.slice(wordCursor, wordCursor + targetWords).join(' '));
      wordCursor += targetWords;
    }
    valueParagraphs.forEach((paragraph, index) => {
      replaceParagraphTextPreservingRuns(paragraph, chunks[index] || '', true);
    });
  });

  // Remove only workflow markers; all original paragraphs, runs, drawings,
  // text boxes, tables, section properties and package relationships remain.
  [startMarker, endMarker].forEach((marker) => marker.parentNode?.removeChild(marker));
  Array.from(parent.children).filter((node) => markerPattern.test(paragraphText(node))).forEach((marker) => marker.parentNode?.removeChild(marker));

  const serialized = new XMLSerializer().serializeToString(xmlDoc);
  if (!serialized || !serialized.includes('document')) throw new Error('تعذر إعادة إنشاء محتوى مستند وورد.');
  if (/\[\[AMIN_(?:BODY_START|BODY_END|STYLE_|SIDEBAR_)/.test(serialized)) throw new Error('تعذر إزالة علامات المعالجة من قالب Word.');
  if (unmatched.length) {
    console.info('Amin Word template: retained unmatched paragraphs using original Word paragraph styles.', {
      matched,
      inserted: unmatched.length,
    });
  }
  return serialized;
}
function setTemplateMarkerText(paragraph: Element, marker: string, xmlDoc: XMLDocument, ns: string): void {
  const textNodes = Array.from(paragraph.getElementsByTagNameNS(ns, 't'));
  if (!textNodes.length) {
    const run = xmlDoc.createElementNS(ns, 'w:r');
    const rPr = xmlDoc.createElementNS(ns, 'w:rPr');
    rPr.appendChild(xmlDoc.createElementNS(ns, 'w:vanish'));
    run.appendChild(rPr);
    const text = xmlDoc.createElementNS(ns, 'w:t');
    text.textContent = marker;
    run.appendChild(text);
    paragraph.appendChild(run);
    return;
  }
  textNodes.forEach((node, index) => { node.textContent = index === 0 ? marker : ''; });
  let run = textNodes[0].parentElement;
  while (run && run.localName !== 'r') run = run.parentElement;
  if (run) {
    let rPr = Array.from(run.children).find((element) => element.localName === 'rPr') as Element | undefined;
    if (!rPr) {
      rPr = xmlDoc.createElementNS(ns, 'w:rPr');
      run.insertBefore(rPr, run.firstChild);
    }
    if (!rPr.getElementsByTagNameNS(ns, 'vanish').length) rPr.appendChild(xmlDoc.createElementNS(ns, 'w:vanish'));
  }
}
function cloneTemplateMarker(source: Element, marker: string, xmlDoc: XMLDocument, ns: string): Element {
  const paragraph = source.cloneNode(true) as Element;
  setTemplateMarkerText(paragraph, marker, xmlDoc, ns);
  return paragraph;
}
function moveFirstPageSidebarBesideBody(doc: XMLDocument, ns: string): void {
  const body = doc.getElementsByTagNameNS(ns, 'body')[0];
  if (!body) return;
  const isInsideTextBox = (paragraph: Element) => {
    let parent = paragraph.parentElement;
    while (parent && parent !== body) {
      if (parent.localName === 'txbxContent') return true;
      parent = parent.parentElement;
    }
    return false;
  };
  const paragraphs = Array.from(body.getElementsByTagNameNS(ns, 'p')).filter((p) => !isInsideTextBox(p));
  const textboxText = (paragraph: Element) => Array.from(paragraph.getElementsByTagNameNS(ns, 'txbxContent'))
    .map((box) => Array.from(box.getElementsByTagNameNS(ns, 't')).map((node) => node.textContent || '').join(' '))
    .join(' ');
  const sidebarParagraph = paragraphs.find((p) => /الموضوع/.test(textboxText(p)) && /(وكيل|المحام)/.test(textboxText(p)));
  const officeParagraph = paragraphs.find((p) => /مكتب/.test(textboxText(p)) && /(المحام|أحمد)/.test(textboxText(p)));
  if (!sidebarParagraph || !officeParagraph || sidebarParagraph === officeParagraph) return;

  const shapeRuns = Array.from(sidebarParagraph.children).filter((node) => {
    const element = node as Element;
    return element.getElementsByTagNameNS(ns, 'drawing').length > 0 || element.getElementsByTagNameNS(ns, 'pict').length > 0;
  }) as Element[];
  if (!shapeRuns.length) return;

  // Keep the sidebar as a first-page body drawing. It must not be promoted
  // to a repeating header: the original drawing is anchored near the end of
  // the source document, so re-anchor its vertical coordinate to page one
  // before attaching it to the office letterhead paragraph.
  const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  shapeRuns.forEach((run) => {
    const anchors = Array.from(run.getElementsByTagNameNS(drawingNs, 'anchor'));
    anchors.forEach((anchor) => {
      const vertical = Array.from(anchor.children).find((child) => child.localName === 'positionV');
      if (vertical) vertical.setAttribute('relativeFrom', 'page');
      const wrap = Array.from(anchor.children).find((child) => child.localName.startsWith('wrap'));
      if (wrap) {
        const square = doc.createElementNS(drawingNs, 'wp:wrapSquare');
        square.setAttribute('wrapText', 'bothSides');
        anchor.replaceChild(square, wrap);
      } else {
        const square = doc.createElementNS(drawingNs, 'wp:wrapSquare');
        square.setAttribute('wrapText', 'bothSides');
        const extent = Array.from(anchor.children).find((child) => child.localName === 'extent');
        anchor.insertBefore(square, extent || null);
      }
      anchor.setAttribute('layoutInCell', '1');
    });
    officeParagraph.appendChild(run);
  });
}

function setTemplateTextboxParagraph(paragraph: Element, value: string, xmlDoc: XMLDocument, ns: string): void {
  const textNodes = Array.from(paragraph.getElementsByTagNameNS(ns, 't'));
  if (textNodes.length) {
    textNodes.forEach((node, index) => { node.textContent = index === 0 ? value : ''; });
    return;
  }
  const run = xmlDoc.createElementNS(ns, 'w:r');
  const text = xmlDoc.createElementNS(ns, 'w:t');
  text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  text.textContent = value;
  run.appendChild(text);
  paragraph.appendChild(run);
}

async function prepareDocxTemplateBlob(templateBlob: Blob): Promise<Blob> {
  // Keep the uploaded DOCX package intact. Its header/footer, logos, page borders,
  // section geometry, tables, sidebars, relationships and margins belong to the
  // lawyer's chosen template and must never be replaced with account defaults.
  const zip = await JSZip.loadAsync(templateBlob);
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  const entry = zip.file('word/document.xml');
  if (!entry) throw new Error('ملف Word المختار لا يحتوي على مستند DOCX صالح.');
  const xmlDoc = new DOMParser().parseFromString(await entry.async('text'), 'application/xml');
  if (xmlDoc.getElementsByTagName('parsererror').length) throw new Error('تعذر قراءة بنية قالب Word الأصلي.');
  const body = xmlDoc.getElementsByTagNameNS(ns, 'body')[0];
  if (!body) throw new Error('لم يتم العثور على متن داخل قالب Word.');
  // Preserve every floating object at its exact original anchor; do not reposition the sidebar.
  const getText = (element: Element) => Array.from(element.getElementsByTagNameNS(ns, 't')).map((node) => node.textContent || '').join('').trim();
  // Paragraphs inside floating text boxes are fixed template furniture, not body text.
  const isInsideTextBox = (paragraph: Element): boolean => {
    let ancestor = paragraph.parentElement;
    while (ancestor && ancestor !== body) {
      if (ancestor.localName === 'txbxContent') return true;
      ancestor = ancestor.parentElement;
    }
    return false;
  };
  const paragraphs = Array.from(body.getElementsByTagNameNS(ns, 'p')).filter((paragraph) => !isInsideTextBox(paragraph));
  const existingAnchor = paragraphs.find((paragraph) => getText(paragraph) === '[[AMIN_BODY_START]]');
  const existingEnd = paragraphs.find((paragraph) => getText(paragraph) === '[[AMIN_BODY_END]]' && paragraph.parentNode === existingAnchor?.parentNode);
  let anchor = existingAnchor || null;

  if (!anchor) {
    const headerPattern = /بسم\s+الله|إن\s+الحكم\s+إلا\s+لله|مكتب|المحام[ىي]|ميدان\s+السيد\s+البدوي|طنطا|012\d{8,}/;
    const startPattern = /^(مذكر|صحيف|امام\s+محكم|في\s+الدعوى\s+رقم|الدعوى\s+رقم|انه\s+في\s+يوم|محضر\s+اعلان|اعلان|انذار|تظلم|مقدمه|بدفاع|السيد\s+المستشار|الوقائع|الموضوع|طلبات|اسباب\s+الطعن|بناءً?\s+على\s+طلب|طلب)/;
    anchor = paragraphs.find((paragraph) => {
      const value = getText(paragraph);
      if (!value || headerPattern.test(value)) return false;
      if (paragraph.getElementsByTagNameNS(ns, 'drawing').length ||
          paragraph.getElementsByTagNameNS(ns, 'pict').length ||
          paragraph.getElementsByTagNameNS(ns, 'txbxContent').length) return false;
      const normalized = normalizeTemplateText(value);
      return startPattern.test(normalized) || /^(بناء على طلب|بناء على|انه في يوم|انذار رسمي|محضر اعلان|الموضوع|الوقائع|مذكرة بدفاع|صحيفة دعوى)/.test(normalized);
    }) || paragraphs.find((paragraph) => {
      const value = getText(paragraph);
      return value.length > 45 && !headerPattern.test(value) &&
        !paragraph.getElementsByTagNameNS(ns, 'drawing').length &&
        !paragraph.getElementsByTagNameNS(ns, 'pict').length &&
        !paragraph.getElementsByTagNameNS(ns, 'txbxContent').length;
    }) || null;
    if (!anchor) throw new Error('لم أستطع تحديد بداية المتن في هذا القالب بأمان. اختر قالبًا يحتوي على متن واضح.');
  }

  // Do not rewrite the template's office identity, page furniture or margins.

  if (existingAnchor && existingEnd) {
    zip.file('word/document.xml', new XMLSerializer().serializeToString(xmlDoc));
    return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  const anchorParent = anchor.parentNode;
  if (!anchorParent) throw new Error('تعذر تحديد حاوية متن القالب.');
  const localChildren = Array.from(anchorParent.childNodes);
  const anchorIndex = localChildren.indexOf(anchor);
  const candidates = localChildren.slice(anchorIndex + 1).filter((element): element is Element =>
    element.nodeType === Node.ELEMENT_NODE &&
    (element as Element).localName === 'p' &&
    getText(element as Element) &&
    !/^\[\[AMIN_(BODY|STYLE)_/.test(getText(element as Element)) &&
    !(element as Element).getElementsByTagNameNS(ns, 'drawing').length &&
    !(element as Element).getElementsByTagNameNS(ns, 'pict').length &&
    !(element as Element).getElementsByTagNameNS(ns, 'txbxContent').length
  );
  const styleSources: Record<string, Element> = {};
  for (const paragraph of candidates) {
    const value = getText(paragraph);
    let kind = classifyTemplateLine(value);
    if (kind === 'BODY' && isHeadingLike(value, paragraph)) kind = 'HEADING';
    if (kind === 'BODY' && value.length > 55 && !styleSources.BODY) styleSources.BODY = paragraph;
    if (kind !== 'BODY' && !styleSources[kind]) styleSources[kind] = paragraph;
  }
  if (!styleSources.BODY) {
    const firstBody = candidates.find((paragraph) => getText(paragraph).length > 20 && !isHeadingLike(getText(paragraph), paragraph));
    styleSources.BODY = firstBody || anchor;
  }
  if (!styleSources.HEADING) {
    const heading = candidates.find((paragraph) => isHeadingLike(getText(paragraph), paragraph));
    if (heading) styleSources.HEADING = heading;
  }

  const startMarker = cloneTemplateMarker(anchor, '[[AMIN_BODY_START]]', xmlDoc, ns);
  anchorParent.insertBefore(startMarker, anchor);
  const styleOrder = ['TITLE','RECIPIENT','PARTY','SEPARATOR','CASE_META','GREET','DATE','HEADING','BODY','LIST','REQUEST','CLOSING','SIGNATURE','INTRO'];
  let insertAfter: Node = startMarker;
  styleOrder.forEach((kind) => {
    const source = styleSources[kind];
    if (!source) return;
    const marker = cloneTemplateMarker(source, '[[AMIN_STYLE_' + kind + ']]', xmlDoc, ns);
    anchorParent.insertBefore(marker, insertAfter.nextSibling);
    insertAfter = marker;
  });

  const endMarker = cloneTemplateMarker(anchor, '[[AMIN_BODY_END]]', xmlDoc, ns);
  // The body may continue after a floating sidebar or a drawing embedded in
  // a paragraph. Place the end marker after the final ordinary body paragraph,
  // not before the first floating object; otherwise all later sample paragraphs
  // survive the replacement and are appended after the newly generated text.
  // End the replaceable range at the actual end of the Word body, immediately
  // before section properties. This prevents old paragraphs (including final
  // summons/closing lines) from surviving because they mention the office city.
  // Floating drawings/textboxes in the range are retained by replaceDocxBodyXml;
  // section geometry remains untouched.
  const sectionProperties = Array.from(anchorParent.children).find((node) => (node as Element).localName === 'sectPr') as Element | undefined;
  if (sectionProperties) anchorParent.insertBefore(endMarker, sectionProperties);
  else anchorParent.appendChild(endMarker);
  zip.file('word/document.xml', new XMLSerializer().serializeToString(xmlDoc));
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
async function promoteTemplateSidebarToRepeatingHeader(zip: JSZip): Promise<void> {
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const relNs = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const officeRelNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const documentEntry = zip.file('word/document.xml');
  const relEntry = zip.file('word/_rels/document.xml.rels');
  if (!documentEntry || !relEntry) return;

  const doc = new DOMParser().parseFromString(await documentEntry.async('text'), 'application/xml');
  const relDoc = new DOMParser().parseFromString(await relEntry.async('text'), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length || relDoc.getElementsByTagName('parsererror').length) return;
  const body = doc.getElementsByTagNameNS(ns, 'body')[0];
  const sectPr = body ? Array.from(body.children).find((node) => (node as Element).localName === 'sectPr') as Element | undefined : undefined;
  if (!body || !sectPr) return;

  const paragraphs = Array.from(body.getElementsByTagNameNS(ns, 'p')).filter((paragraph) => {
    let ancestor = paragraph.parentElement;
    while (ancestor && ancestor !== body) {
      if (ancestor.localName === 'txbxContent') return false;
      ancestor = ancestor.parentElement;
    }
    return true;
  });
  const sidebarParagraph = paragraphs.find((paragraph) => {
    const boxes = Array.from(paragraph.getElementsByTagNameNS(ns, 'txbxContent'));
    return boxes.some((box) => {
      const value = Array.from(box.getElementsByTagNameNS(ns, 't')).map((node) => node.textContent || '').join(' ').replace(/\\s+/g, ' ');
      return /الموضوع/.test(value) && /(وكيل|المحام)/.test(value);
    });
  });
  if (!sidebarParagraph) return;

  // Word normally nests w:drawing/w:pict inside w:r. Move the complete direct
  // paragraph child (usually that run), not only drawings that happen to be
  // direct paragraph children; otherwise the sidebar remains in the body flow
  // and is pushed to the last page as the generated text grows.
  // The office letterhead and the sidebar may share one paragraph after
  // first-page positioning. Move only the drawing whose textbox contains the
  // sidebar fields; never move the office identity/logo with it.
  const shapeNodes = Array.from(sidebarParagraph.children).filter((node) => {
    const element = node as Element;
    const hasDrawing = ['drawing', 'pict'].includes(element.localName) ||
      element.getElementsByTagNameNS(ns, 'drawing').length > 0 ||
      element.getElementsByTagNameNS(ns, 'pict').length > 0;
    if (!hasDrawing) return false;
    const text = Array.from(element.getElementsByTagNameNS(ns, 'txbxContent'))
      .map((box) => Array.from(box.getElementsByTagNameNS(ns, 't')).map((item) => item.textContent || '').join(' '))
      .join(' ');
    return /الموضوع/.test(text) && /(وكيل|المحام)/.test(text);
  }) as Element[];
  if (!shapeNodes.length) return;

  const relRoot = relDoc.documentElement;
  const relationships = Array.from(relRoot.children) as Element[];
  const headerReferences = Array.from(sectPr.getElementsByTagNameNS(ns, 'headerReference'));
  const defaultReference = headerReferences.find((item) => item.getAttributeNS(ns, 'type') === 'default') || headerReferences[0];
  let headerPath = '';
  let relId = defaultReference?.getAttributeNS(officeRelNs, 'id') || '';
  let relationship = relationships.find((item) => item.getAttribute('Id') === relId && String(item.getAttribute('Type') || '').endsWith('/header'));

  if (relationship) {
    const target = relationship.getAttribute('Target') || '';
    headerPath = target.startsWith('/') ? target.slice(1) : target.startsWith('word/') ? target : 'word/' + (target.startsWith('./') ? target.slice(2) : target);
  } else {
    let headerNumber = 1;
    while (zip.file('word/header' + headerNumber + '.xml')) headerNumber += 1;
    headerPath = 'word/header' + headerNumber + '.xml';
    relId = 'rIdAminSidebarHeader';
    const usedIds = relationships.map((item) => item.getAttribute('Id') || '');
    while (usedIds.includes(relId)) relId += '1';
    relationship = relDoc.createElementNS(relNs, 'Relationship');
    relationship.setAttribute('Id', relId);
    relationship.setAttribute('Type', officeRelNs + '/header');
    relationship.setAttribute('Target', 'header' + headerNumber + '.xml');
    relRoot.appendChild(relationship);

    const headerReference = doc.createElementNS(ns, 'w:headerReference');
    headerReference.setAttributeNS(ns, 'w:type', 'default');
    headerReference.setAttributeNS(officeRelNs, 'r:id', relId);
    sectPr.insertBefore(headerReference, sectPr.firstChild);
    zip.file('word/_rels/document.xml.rels', new XMLSerializer().serializeToString(relDoc));
    zip.file('word/document.xml', new XMLSerializer().serializeToString(doc));

    const typesEntry = zip.file('[Content_Types].xml');
    if (typesEntry) {
      const typesDoc = new DOMParser().parseFromString(await typesEntry.async('text'), 'application/xml');
      const typesRoot = typesDoc.documentElement;
      const partName = '/' + headerPath;
      const hasOverride = Array.from(typesRoot.children).some((item) => (item as Element).getAttribute('PartName') === partName);
      if (!hasOverride) {
        const override = typesDoc.createElementNS('http://schemas.openxmlformats.org/package/2006/content-types', 'Override');
        override.setAttribute('PartName', partName);
        override.setAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml');
        typesRoot.appendChild(override);
        zip.file('[Content_Types].xml', new XMLSerializer().serializeToString(typesDoc));
      }
    }
  }

  let headerDoc: XMLDocument;
  const existingHeader = zip.file(headerPath);
  if (existingHeader) {
    headerDoc = new DOMParser().parseFromString(await existingHeader.async('text'), 'application/xml');
    if (headerDoc.getElementsByTagName('parsererror').length) throw new Error('تعذر قراءة رأس الصفحة الأصلي لإضافة الهامش الجانبي مع الحفاظ عليه.');
  } else {
    headerDoc = new DOMParser().parseFromString(
      '<w:hdr xmlns:w="' + ns + '" xmlns:r="' + officeRelNs + '" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"></w:hdr>',
      'application/xml'
    );
  }
  const header = headerDoc.documentElement;
  const paragraph = headerDoc.createElementNS(ns, 'w:p');
  const pPr = headerDoc.createElementNS(ns, 'w:pPr');
  const spacing = headerDoc.createElementNS(ns, 'w:spacing');
  spacing.setAttributeNS(ns, 'w:before', '0');
  spacing.setAttributeNS(ns, 'w:after', '0');
  pPr.appendChild(spacing);
  paragraph.appendChild(pPr);
  const drawingNs = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
  shapeNodes.forEach((shapeNode) => {
    const clonedShape = headerDoc.importNode(shapeNode, true) as Element;
    Array.from(clonedShape.getElementsByTagNameNS(drawingNs, 'anchor')).forEach((anchor) => {
      const horizontal = Array.from(anchor.children).find((child) => child.localName === 'positionH');
      const vertical = Array.from(anchor.children).find((child) => child.localName === 'positionV');
      if (horizontal) horizontal.setAttribute('relativeFrom', 'page');
      if (vertical) vertical.setAttribute('relativeFrom', 'page');
      Array.from(anchor.children).filter((child) => child.localName.startsWith('wrap')).forEach((wrap) => wrap.remove());
      const square = headerDoc.createElementNS(drawingNs, 'wp:wrapSquare');
      square.setAttribute('wrapText', 'bothSides');
      const extent = Array.from(anchor.children).find((child) => child.localName === 'extent');
      anchor.insertBefore(square, extent || null);
      anchor.setAttribute('layoutInCell', '1');
    });
    paragraph.appendChild(clonedShape);
    shapeNode.remove();
  });
  header.appendChild(paragraph);
  zip.file(headerPath, new XMLSerializer().serializeToString(headerDoc));
  zip.file('word/document.xml', new XMLSerializer().serializeToString(doc));
}
async function makeTemplateDocxBlob(content: string, templateBlob: Blob, templateId: string, options: LegalWordExportOptions): Promise<Blob> {
  const preparedTemplate = await prepareDocxTemplateBlob(templateBlob);
  const zip = await JSZip.loadAsync(preparedTemplate);
  const documentEntry = zip.file('word/document.xml');
  if (!documentEntry) throw new Error('قالب وورد لا يحتوي على ملف document.xml صالح.');
  const xmlDoc = new DOMParser().parseFromString(await documentEntry.async('text'), 'application/xml');
  if (xmlDoc.getElementsByTagName('parsererror').length) throw new Error('ملف Word يحتوي على XML غير صالح.');
  // Template mode intentionally preserves the DOCX's own section/page margins.
  const updatedXml = replaceDocxBodyXml(new XMLSerializer().serializeToString(xmlDoc), content, templateId, options);
  zip.file('word/document.xml', updatedXml);
  // Keep the original sidebar drawing in its original paragraph and anchor.
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function htmlToWordParagraphs(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html || '<p></p>', 'text/html');
  const sourceBlocks: Element[] = [];
  const collectBlocks = (parent: Element) => {
    Array.from(parent.children).forEach((element) => {
      const tag = element.tagName.toLowerCase();
      if (tag === 'table' || ['p','h1','h2','h3','h4','li','blockquote','hr'].includes(tag)) {
        sourceBlocks.push(element);
      } else if (tag === 'ul' || tag === 'ol') {
        Array.from(element.children).filter((child) => child.tagName.toLowerCase() === 'li').forEach((item) => sourceBlocks.push(item));
      } else if (tag === 'div' && !Array.from(element.children).some((child) => ['p','h1','h2','h3','h4','div','table','li','blockquote','hr','ul','ol'].includes(child.tagName.toLowerCase()))) {
        sourceBlocks.push(element);
      } else {
        collectBlocks(element);
      }
    });
  };
  collectBlocks(doc.body);
  if (!sourceBlocks.length) sourceBlocks.push(doc.body);
  return sourceBlocks.map((block) => {
    const blockTag = block.tagName.toLowerCase();
    if (block.getAttribute('data-page-break') === 'true') return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    if (blockTag === 'hr') return '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="64748B"/></w:pBdr></w:pPr></w:p>';
    if (blockTag === 'table') {
      const rows = Array.from(block.querySelectorAll('tr')).map((row) => {
        const cells = Array.from(row.children).filter((cell) => ['TD','TH'].includes(cell.tagName)).map((cell) => {
          const isHeader = cell.tagName === 'TH';
          const cellText = xmlEscape((cell.textContent || '').trim());
          return '<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/><w:tcBorders><w:top w:val="single" w:sz="6" w:color="475569"/><w:left w:val="single" w:sz="6" w:color="475569"/><w:bottom w:val="single" w:sz="6" w:color="475569"/><w:right w:val="single" w:sz="6" w:color="475569"/></w:tcBorders>' + (isHeader ? '<w:shd w:fill="E2E8F0"/>' : '') + '</w:tcPr><w:p><w:pPr><w:bidi/><w:jc w:val="right"/></w:pPr><w:r><w:rPr>' + (isHeader ? '<w:b/><w:bCs/>' : '') + '<w:rFonts w:ascii="Traditional Arabic" w:hAnsi="Traditional Arabic" w:cs="Traditional Arabic"/><w:rtl/></w:rPr><w:t xml:space="preserve">' + cellText + '</w:t></w:r></w:p></w:tc>';
        }).join('');
        return '<w:tr>' + cells + '</w:tr>';
      }).join('');
      return '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="single" w:sz="6" w:color="475569"/><w:left w:val="single" w:sz="6" w:color="475569"/><w:bottom w:val="single" w:sz="6" w:color="475569"/><w:right w:val="single" w:sz="6" w:color="475569"/><w:insideH w:val="single" w:sz="4" w:color="94A3B8"/><w:insideV w:val="single" w:sz="4" w:color="94A3B8"/></w:tblBorders></w:tblPr>' + rows + '</w:tbl>';
    }
    const runs: string[] = [];
    const walk = (node: Node, bold = false, italic = false, underline = false, strike = false) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.textContent || '';
        if (!value) return;
        const runStyle = (bold ? '<w:b/><w:bCs/>' : '') + (italic ? '<w:i/><w:iCs/>' : '') +
          (underline ? '<w:u w:val="single"/>' : '') + (strike ? '<w:strike/>' : '');
        runs.push(`<w:r><w:rPr>${runStyle}<w:rFonts w:ascii="Traditional Arabic" w:hAnsi="Traditional Arabic" w:cs="Traditional Arabic"/><w:rtl/></w:rPr><w:t xml:space="preserve">${xmlEscape(value.replace(/\\s+/g, ' '))}</w:t></w:r>`);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as Element;
      const tag = element.tagName.toLowerCase();
      const decoration = (element.getAttribute('style') || '').toLowerCase();
      if (tag === 'br') {
        runs.push('<w:r><w:br/></w:r>');
        return;
      }
      Array.from(element.childNodes).forEach((child) => walk(
        child,
        bold || tag === 'b' || tag === 'strong' || /font-weight:\s*(bold|[6-9]00)/.test(decoration),
        italic || tag === 'i' || tag === 'em' || /font-style:\s*italic/.test(decoration),
        underline || tag === 'u' || /text-decoration[^;]*underline/.test(decoration),
        strike || tag === 's' || tag === 'del' || /text-decoration[^;]*line-through/.test(decoration)
      ));
    };
    Array.from(block.childNodes).forEach((child) => walk(child));
    const tag = block.tagName.toLowerCase();
    // Preserve intentional empty paragraphs from the editor instead of silently
    // collapsing the lawyer's chosen blank-line spacing during Word export.
    if (!(block.textContent || '').trim()) {
      return /^(p|div)$/.test(tag)
        ? '<w:p><w:pPr><w:bidi/><w:spacing w:after="100" w:line="300" w:lineRule="auto"/></w:pPr><w:r><w:t xml:space="preserve"> </w:t></w:r></w:p>'
        : '';
    }
    const heading = /^h[1-3]$/.test(tag);
    const textAlign = (block as HTMLElement).style?.textAlign || '';
    const paragraphAlign = textAlign === 'center' ? 'center' : textAlign === 'left' ? 'left' : textAlign === 'right' ? 'right' : heading ? 'center' : 'both';
    const listIndent = tag === 'li' ? '<w:ind w:right="360"/>' : '';
    const listParent = block.parentElement;
    const listMarker = tag !== 'li' ? '' : listParent?.tagName.toLowerCase() === 'ol'
      ? `${Array.from(listParent.children).indexOf(block) + 1}. `
      : '• ';
    const markerRun = listMarker ? `<w:r><w:rPr><w:rFonts w:ascii="Traditional Arabic" w:hAnsi="Traditional Arabic" w:cs="Traditional Arabic"/><w:rtl/></w:rPr><w:t xml:space="preserve">${xmlEscape(listMarker)}</w:t></w:r>` : '';
    const shape = block.getAttribute('data-legal-shape') || '';
    const shapeBorder = shape === 'box' || shape === 'note'
      ? '<w:pBdr><w:top w:val="single" w:sz="8" w:space="6" w:color="64748B"/><w:left w:val="single" w:sz="8" w:space="6" w:color="64748B"/><w:bottom w:val="single" w:sz="8" w:space="6" w:color="64748B"/><w:right w:val="single" w:sz="8" w:space="6" w:color="64748B"/></w:pBdr>'
      : shape === 'line' ? '<w:pBdr><w:bottom w:val="single" w:sz="12" w:space="4" w:color="64748B"/></w:pBdr>' : '';
    return `<w:p><w:pPr><w:bidi/><w:jc w:val="${paragraphAlign}"/><w:spacing w:after="100" w:line="300" w:lineRule="auto"/>${listIndent}${shapeBorder}${heading ? '<w:keepNext/>' : ''}</w:pPr>${markerRun}${runs.join('')}</w:p>`;
  }).filter(Boolean).join('') || '<w:p><w:pPr><w:bidi/><w:jc w:val="both"/></w:pPr></w:p>';
}



export interface EditorWordSnapshot {
  html: string;
  baseTitle: string;
  userId?: string;
  templateId?: string;
  fontFamily?: string;
  fontSize?: string;
  templateKind?: 'memo' | 'petition' | 'announcement' | 'other';
  officeText?: string;
  officeName?: string;
  pageMarginCm?: number;
  basmala?: string;
  logoDataUrl?: string;
  sidebarSubject?: string;
  sidebarSession?: string;
  sidebarRole?: string;
  templateApplied?: boolean;
}

function wordParagraph(text: string, align: 'right' | 'center' = 'right', bold = false): string {
  return '<w:p><w:pPr><w:bidi/><w:jc w:val="' + align + '"/><w:spacing w:after="100"/></w:pPr><w:r><w:rPr>' +
    (bold ? '<w:b/><w:bCs/>' : '') +
    '<w:rFonts w:ascii="Traditional Arabic" w:hAnsi="Traditional Arabic" w:cs="Traditional Arabic"/><w:rtl/></w:rPr><w:t xml:space="preserve">' +
    xmlEscape(text) + '</w:t></w:r></w:p>';
}

function createWordLogoDrawing(): string {
  return '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
    '<wp:extent cx="762000" cy="762000"/><wp:docPr id="1" name="شعار المكتب"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
    '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="office-logo"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rIdLogo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="762000" cy="762000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';
}

function createOfficeHeader(snapshot: EditorWordSnapshot, hasLogo: boolean): string {
  const office = (snapshot.officeName || snapshot.officeText || '').trim();
  const basmala = (snapshot.basmala || 'بسم الله الرحمن الرحيم').trim();
  const basmalaParagraph = wordParagraph(basmala, 'center', true);
  if (snapshot.templateKind === 'announcement') return basmalaParagraph;
  const officeParagraph = office ? wordParagraph(office, 'center', true) : '';
  const logoParagraph = hasLogo ? createWordLogoDrawing() : '';
  const officeCell = '<w:tc><w:tcPr><w:tcW w:w="8500" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>' +
    (officeParagraph || wordParagraph('مكتب المحامي', 'center', true)) + '</w:tc>';
  const logoCell = '<w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>' +
    (logoParagraph || '<w:p/>') + '</w:tc>';
  const headerTable = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:bidiVisual/>' +
    '<w:tblBorders><w:top w:val="dotted" w:sz="12" w:color="000000"/><w:left w:val="dotted" w:sz="12" w:color="000000"/><w:bottom w:val="dotted" w:sz="12" w:color="000000"/><w:right w:val="dotted" w:sz="12" w:color="000000"/></w:tblBorders>' +
    '</w:tblPr><w:tblGrid><w:gridCol w:w="8500"/><w:gridCol w:w="1500"/></w:tblGrid><w:tr>' + officeCell + logoCell + '</w:tr></w:tbl>';
  return basmalaParagraph + headerTable + '<w:p/>';
}

function createAnnouncementSidebar(snapshot: EditorWordSnapshot): string {
  const rows = [
    ['الموضوع', snapshot.sidebarSubject || ''],
    ['الجلسة', snapshot.sidebarSession || ''],
    ['الصفة', snapshot.sidebarRole || ''],
  ];
  const rowXml = rows.map(([label, value]) =>
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>' +
    wordParagraph(label, 'center', true) + wordParagraph(value || 'ــــــــــــــــ', 'center') + '</w:tc></w:tr>'
  ).join('');
  const officeHeading = wordParagraph(snapshot.officeName || snapshot.officeText || 'مكتب المحامي', 'center', true);
  const lawyerHeading = wordParagraph('المحامي', 'center', true);
  return officeHeading + '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
    '<w:top w:val="single" w:sz="12" w:color="000000"/><w:left w:val="single" w:sz="12" w:color="000000"/><w:bottom w:val="single" w:sz="12" w:color="000000"/><w:right w:val="single" w:sz="12" w:color="000000"/>' +
    '<w:insideH w:val="single" w:sz="6" w:color="000000"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>' + rowXml + '</w:tbl>' + lawyerHeading;
}

export async function exportEditorSnapshotToWord(snapshot: EditorWordSnapshot): Promise<void> {
  const html = (snapshot.html || '').trim();
  if (!html || !new DOMParser().parseFromString(html, 'text/html').body.textContent?.trim()) {
    window.alert('اكتب محتوى المستند أولاً قبل التحميل.');
    return;
  }
  if (snapshot.templateApplied && (!snapshot.templateKind || !snapshot.templateId || !snapshot.userId)) {
    window.alert('لم يتم تحميل ملف القالب الأصلي. اختر القالب مرة أخرى قبل التحميل.');
    return;
  }
  try {
    if (snapshot.templateApplied && snapshot.templateId && snapshot.userId) {
      const template = await getLegalDocTemplate(snapshot.templateId, snapshot.userId);
      if (!template) throw new Error('القالب الأصلي غير موجود في خزينة هذا المتصفح. أعد حفظه ثم اختره مرة أخرى.');
      const preparedTemplate = await prepareDocxTemplateBlob(template.blob);
      const templateText = htmlToTemplateText(html);
      if (!templateText.trim()) throw new Error('اكتب محتوى المستند قبل التحميل.');
      // Always use the uploaded reference document's own style samples.
      // Do not substitute a built-in memo/petition/announcement profile based on its filename.
      const blob = await makeTemplateDocxBlob(templateText, preparedTemplate, template.id, {
        userId: snapshot.userId,
        officeName: snapshot.officeName,
        pageMarginCm: snapshot.pageMarginCm,
        templateId: snapshot.templateId,
        sidebarSubject: snapshot.sidebarSubject,
        sidebarSession: snapshot.sidebarSession,
        sidebarRole: snapshot.sidebarRole,
      });
      const cleanTitle = (snapshot.baseTitle || 'مستند_قانوني').replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) || 'مستند_قانوني';
      downloadBlob(blob, cleanTitle + '_' + Date.now() + '.docx');
      return;
    }
    const zip = new JSZip();
    const logoMatch = (snapshot.logoDataUrl || '').match(/^data:image\/(png|jpe?g);base64,([A-Za-z0-9+/=]+)$/i);
    const logoExtension = logoMatch ? (logoMatch[1].toLowerCase() === 'png' ? 'png' : 'jpg') : '';
    const logoMime = logoExtension === 'png' ? 'image/png' : 'image/jpeg';
    const hasLogo = Boolean(logoMatch);
    const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      (hasLogo ? '<Default Extension="' + logoExtension + '" ContentType="' + logoMime + '"/>' : '') +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '</Types>';
    zip.file('[Content_Types].xml', contentTypes);
    zip.folder('_rels')!.file('.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>');
    if (hasLogo && logoMatch) zip.folder('word')!.folder('media')!.file('office-logo.' + logoExtension, Uint8Array.from(atob(logoMatch[2]), (char) => char.charCodeAt(0)));
    const relationships = hasLogo
      ? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLogo" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/office-logo.' + logoExtension + '"/></Relationships>'
      : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>';
    zip.folder('word')!.folder('_rels')!.file('document.xml.rels', relationships);

    const contentXml = htmlToWordParagraphs(html);
    const headerXml = snapshot.templateApplied ? createOfficeHeader(snapshot, hasLogo) : '';
    let bodyContent = contentXml;
    if (snapshot.templateKind === 'announcement') {
      const sidebarXml = createAnnouncementSidebar(snapshot);
      const mainCell = '<w:tc><w:tcPr><w:tcW w:w="7000" w:type="dxa"/><w:vAlign w:val="top"/></w:tcPr>' + contentXml + '<w:p/></w:tc>';
      const sideCell = '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:vAlign w:val="top"/></w:tcPr>' + sidebarXml + '<w:p/></w:tc>';
      bodyContent = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:bidiVisual/>' +
        '<w:tblBorders><w:top w:val="nil"/><w:left w:val="nil"/><w:bottom w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>' +
        '</w:tblPr><w:tblGrid><w:gridCol w:w="7000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' + mainCell + sideCell + '</w:tr></w:tbl>';
    }
    const pageBorders = snapshot.templateApplied
      ? '<w:pgBorders w:offsetFrom="page"><w:top w:val="double" w:sz="12" w:space="18" w:color="000000"/><w:left w:val="double" w:sz="12" w:space="18" w:color="000000"/><w:bottom w:val="double" w:sz="12" w:space="18" w:color="000000"/><w:right w:val="double" w:sz="12" w:space="18" w:color="000000"/></w:pgBorders>'
      : '';
    const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<w:body>' + headerXml + bodyContent +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="' + Math.round((Number(snapshot.pageMarginCm) || 2) * 567) + '" w:right="' + Math.round((Number(snapshot.pageMarginCm) || 2) * 567) + '" w:bottom="' + Math.round((Number(snapshot.pageMarginCm) || 2) * 567) + '" w:left="' + Math.round((Number(snapshot.pageMarginCm) || 2) * 567) + '" w:header="360" w:footer="360" w:gutter="0"/>' +
      pageBorders + '</w:sectPr></w:body></w:document>';
    zip.folder('word')!.file('document.xml', documentXml);
    const size = Math.max(20, Math.min(40, Math.round(Number.parseFloat(snapshot.fontSize || '18') * 1.5)));
    const family = xmlEscape(snapshot.fontFamily || 'Traditional Arabic');
    zip.folder('word')!.file('styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults>' +
      '<w:rPrDefault><w:rPr><w:rFonts w:ascii="' + family + '" w:hAnsi="' + family + '" w:cs="' + family + '"/><w:sz w:val="' + size + '"/><w:szCs w:val="' + size + '"/><w:rtl/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:bidi/><w:jc w:val="both"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>');
    const cleanTitle = (snapshot.baseTitle || 'مستند_قانوني').replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) || 'مستند_قانوني';
    const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    downloadBlob(blob, cleanTitle + '_' + Date.now() + '.docx');
  } catch (error) {
    console.error('Editor snapshot Word export failed:', error);
    window.alert(error instanceof Error ? error.message : 'تعذر إنشاء ملف Word من المستند الحالي.');
  }
}

function removeUnpairedMarkdownMarkers(value: string): string {
  let result = value;
  // Keep balanced markers so the DOCX writer can turn them into real Word formatting.
  // Remove only orphan markers that otherwise leak visibly into the exported document.
  for (const marker of ['**', '__', '~~']) {
    const positions: number[] = [];
    let from = 0;
    while (true) {
      const index = result.indexOf(marker, from);
      if (index < 0) break;
      positions.push(index);
      from = index + marker.length;
    }
    if (positions.length % 2 === 1) {
      const last = positions[positions.length - 1];
      result = result.slice(0, last) + result.slice(last + marker.length);
    }
  }
  // A single asterisk is an italic marker only when it is not part of a double marker.
  const singles: number[] = [];
  for (let i = 0; i < result.length; i += 1) {
    if (result[i] === '*' && result[i - 1] !== '*' && result[i + 1] !== '*') singles.push(i);
  }
  if (singles.length % 2 === 1) {
    const last = singles[singles.length - 1];
    result = result.slice(0, last) + result.slice(last + 1);
  }
  return result;
}

function htmlToTemplateText(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html || '<p></p>', 'text/html');
  const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeText(node.textContent || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    if (tag === 'br') return '\n';
    const content = Array.from(element.childNodes).map(inline).join('');
    if (tag === 'strong' || tag === 'b' || tag === 'em' || tag === 'i' || tag === 'u' || tag === 's' || tag === 'del') {
      const outputTag = tag === 'b' ? 'strong' : tag === 'i' ? 'em' : tag === 'del' ? 's' : tag;
      return '<' + outputTag + '>' + content + '</' + outputTag + '>';
    }
    return content;
  };
  const blocks: string[] = [];
  const visit = (element: Element) => {
    const tag = element.tagName.toLowerCase();
    if (element.getAttribute('data-page-break') === 'true') {
      blocks.push('[[AMIN_PAGE_BREAK]]');
      return;
    }
    if (tag === 'table') {
      Array.from(element.querySelectorAll('tr')).forEach((row) => {
        const cells = Array.from(row.children).filter((cell) => ['TD', 'TH'].includes(cell.tagName));
        const values = cells.map((cell) => Array.from(cell.childNodes).map(inline).join('').trim()).filter(Boolean);
        if (values.length) blocks.push(values.join('  |  '));
      });
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      Array.from(element.children).forEach((item, index) => {
        const value = Array.from(item.childNodes).map(inline).join('').trim();
        if (value) blocks.push((tag === 'ol' ? String(index + 1) + '- ' : '• ') + value);
      });
      return;
    }
    if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'li'].includes(tag)) {
      const value = Array.from(element.childNodes).map(inline).join('').replace(/\r/g, '');
      const trimmed = value.trim();
      // Keep intentional empty paragraphs as real blank lines. They carry the
      // spacing the lawyer placed between paragraphs and must survive DOCX export.
      if (tag === 'p') blocks.push(trimmed ? value.replace(/^\s+|\s+$/g, '') : '');
      else if (trimmed) blocks.push(/^h[1-4]$/.test(tag) ? '## ' + value.trim() : tag === 'li' ? '• ' + value.trim() : value.trim());
      return;
    }
    Array.from(element.children).forEach(visit);
    if (!element.children.length) {
      const value = inline(element).trim();
      if (value) blocks.push(value);
    }
  };
  Array.from(doc.body.children).forEach(visit);
  return blocks.join('\n');
}
/** Export editor HTML as a real Office Open XML .docx file. */
export async function exportRichLegalDocToWord(html: string, baseTitle = 'مستند_قانوني', options: Pick<LegalWordExportOptions, 'userId' | 'officeName' | 'pageMarginCm' | 'templateId' | 'sidebarSubject' | 'sidebarSession' | 'sidebarRole'> = {}): Promise<void> {
  if (!html?.trim()) return;
  if (options.userId && options.templateId) {
    try {
      const template = await getLegalDocTemplate(options.templateId, options.userId);
      if (!template) throw new Error('قالب Word المختار غير موجود في خزينة هذا المتصفح.');
      const templateText = htmlToTemplateText(html);
      if (!templateText.trim()) throw new Error('اكتب محتوى المستند قبل التصدير.');
      const templateProfileSource = String(template.workType || '') + ' ' + String(template.title || '') + ' ' + String(template.fileName || '');
      const templateProfile = /إعادة\s*إعلان|اعادة\s*اعلان|محضر\s*اعلان/.test(templateProfileSource)
        ? 'amin_builtin_announcement_v1'
        : /صحيف/.test(templateProfileSource)
          ? 'amin_builtin_petition_v1'
          : /مذكر/.test(templateProfileSource)
            ? 'amin_builtin_memo_v1'
            : template.id;
      const blob = await makeTemplateDocxBlob(templateText, template.blob, templateProfile, {
        userId: options.userId,
        officeName: options.officeName,
        pageMarginCm: options.pageMarginCm,
        templateId: options.templateId,
        sidebarSubject: options.sidebarSubject,
        sidebarSession: options.sidebarSession,
        sidebarRole: options.sidebarRole,
      });
      const cleanTitle = baseTitle.replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) || 'مستند_قانوني';
      downloadBlob(blob, cleanTitle + '_' + Date.now() + '.docx');
      return;
    } catch (error) {
      console.error('Template-based rich Word export failed:', error);
      window.alert(error instanceof Error ? error.message : 'تعذر تصدير المستند على قالب Word المختار.');
      return;
    }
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
        // Never force an unrelated first template. If no suitable one matches,
        // the lawyer can choose a specific template manually.
      }
      if (template) {
        const templateProfileSource = `${template.workType || ''} ${template.title || ''} ${template.fileName || ''}`;
        const templateProfile = /إعادة\s*إعلان|اعادة\s*اعلان|محضر\s*اعلان/.test(templateProfileSource)
          ? 'amin_builtin_announcement_v1'
          : /صحيف/.test(templateProfileSource)
            ? 'amin_builtin_petition_v1'
            : /مذكر/.test(templateProfileSource)
              ? 'amin_builtin_memo_v1'
              : template.id;
        const blob = await makeTemplateDocxBlob(content, template.blob, templateProfile, options);
        downloadBlob(blob, `${cleanTitle}_${Date.now()}.docx`);
        return;
      }
      window.alert(options.templateMode === 'manual'
        ? 'تعذر العثور على القالب المختار أو لا يوجد قالب محفوظ صالح. لم يتم تنزيل مستند عام بدلًا منه.'
        : 'لم يتم العثور على قالب مناسب تلقائيًا. اختَر قالبًا يدويًا مناسبًا أو صدّر دون قالب.');
      return;
    } catch (error) {
      console.error('Template-based Word export failed:', error);
      window.alert('فشل تطبيق قالب Word الأصلي، لذلك أوقفنا التصدير بدلًا من تنزيل مستند عادي لا يطابق القالب.');
      return;
    }
  }
  downloadBlob(makeGenericWordBlob(content), `${cleanTitle}_${Date.now()}.doc`);
}
