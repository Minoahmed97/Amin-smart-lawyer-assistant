import React, { useEffect, useRef, useState } from 'react';
import * as mammoth from 'mammoth';
import JSZip from 'jszip';
import { Bold, Italic, AlignRight, AlignCenter, AlignJustify, List, ListOrdered, FileUp, FilePlus2, Download, Sparkles, Paperclip, X, Loader2, Heading2, Undo2, Redo2, ArrowRight } from 'lucide-react';
import { editLegalDocumentWithGemini } from '../services/aiService.ts';
import { exportEditorSnapshotToWord } from '../utils/exportHelper.ts';
import { getLegalDocTemplate, getLegalDocTemplates, saveLegalDocTemplate, type LegalDocTemplate } from '../utils/legalTemplateService.ts';

interface SmartDocumentEditorProps {
  userId: string;
  officeName?: string;
  theme: 'warm-light' | 'dark';
  initialDocument: { content: string; title: string; revision: number };
  onOpenDrafting?: () => void;
  onOpenVault?: () => void;
}

const escapeHtml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const textToHtml = (value: string) => value.split(/\r?\n/).map((line) => line.trim() ? `<p>${escapeHtml(line)}</p>` : '<p><br></p>').join('');
const htmlToText = (value: string) => {
  const doc = new DOMParser().parseFromString(value, 'text/html');
  return (doc.body.innerText || doc.body.textContent || '').trim();
};

// Keep document-formatting markup returned by Gemini; discard scripts and active attributes.
const sanitizeDocumentHtml = (value: string): string => {
  const source = value.replace(/^```(?:html)?\s*/i, '').replace(/\s*```$/, '');
  const doc = new DOMParser().parseFromString(source, 'text/html');
  const allowedTags = new Set(['P','DIV','ASIDE','SPAN','BR','STRONG','B','EM','I','U','S','SUB','SUP','MARK','H1','H2','H3','H4','UL','OL','LI','TABLE','THEAD','TBODY','TR','TH','TD','BLOCKQUOTE','HR']);
  const allowedStyles = new Set(['text-align','direction','font-family','font-size','font-weight','font-style','text-decoration','border','border-top','border-bottom','border-left','border-right','border-style','padding','margin','margin-left','margin-top','background-color','width','height','min-height','overflow','left','right','top','position','z-index','box-sizing','vertical-align','line-height','text-indent','break-before','page-break-before']);
  const clean = (element: Element) => {
    Array.from(element.attributes).forEach((attribute) => {
      const name = attribute.name.toLowerCase();
      if (name === 'style') {
        const declarations = attribute.value.split(';').map((part) => part.trim()).filter(Boolean).filter((part) => {
          const colon = part.indexOf(':');
          return colon > 0 && allowedStyles.has(part.slice(0, colon).trim().toLowerCase()) && !/url\s*\(|expression|javascript:/i.test(part);
        });
        if (declarations.length) element.setAttribute('style', declarations.join(';')); else element.removeAttribute('style');
      } else if (['colspan','rowspan'].includes(name) && ['TD','TH'].includes(element.tagName)) {
        if (!/^\d{1,2}$/.test(attribute.value)) element.removeAttribute(name);
      } else if (name === 'data-page-break' && element.tagName === 'DIV' && attribute.value === 'true') {
        element.setAttribute(name, 'true');
      } else if (name !== 'data-legal-shape') element.removeAttribute(name);
    });
    Array.from(element.children).forEach((child) => {
      if (!allowedTags.has(child.tagName)) child.replaceWith(...Array.from(child.childNodes)); else clean(child);
    });
  };
  Array.from(doc.body.children).forEach((child) => {
    if (allowedTags.has(child.tagName)) clean(child); else child.replaceWith(...Array.from(child.childNodes));
  });
  return doc.body.innerHTML.trim() || textToHtml(value);
};
const resultHtml = (value: string): string => {
  const cleaned = sanitizeDocumentHtml(value);
  return /<(p|div|h[1-4]|table|ul|ol|blockquote|hr)\b/i.test(cleaned) ? cleaned : textToHtml(value);
};

const buildAppliedTemplatePreview = (templateHtml: string, currentDocumentHtml: string): string => {
  try {
    const templateDoc = new DOMParser().parseFromString(templateHtml, 'text/html');
    const page = templateDoc.body.firstElementChild;
    if (!page) return templateHtml;
    const contentLayer = Array.from(page.children).find((element) =>
      element.tagName === 'DIV' && /z-index\s*:\s*1/i.test(element.getAttribute('style') || '')
    );
    if (!contentLayer) return templateHtml;
    const blocks = Array.from(contentLayer.children);
    const bodyStart = /بناء[اً]*\s+على\s+طلب|انه\s+فى\s+يوم|انه\s+في\s+يوم|إنه\s+في\s+يوم|مذكرة\s+بدفاع|صحيفة\s+دعوى|محضر\s+محكمة|الوقائع/i;
    let startIndex = blocks.findIndex((element) => bodyStart.test(element.textContent || ''));
    if (startIndex < 0) {
      startIndex = blocks.findIndex((element) => {
        const value = (element.textContent || '').trim();
        return value.length > 35 && !/بسم\s+الله|مكتب|المحام[ىي]|ميدان\s+السيد\s+البدوي/i.test(value);
      });
    }
    if (startIndex < 0) return templateHtml;
    blocks.slice(startIndex).forEach((element) => element.remove());
    const currentDoc = new DOMParser().parseFromString(sanitizeDocumentHtml(currentDocumentHtml), 'text/html');
    Array.from(currentDoc.body.children).forEach((element) => contentLayer.appendChild(element.cloneNode(true)));
    return templateDoc.body.innerHTML;
  } catch {
    return templateHtml;
  }
};

const enrichDocxLayout = async (file: File, html: string): Promise<string> => {
  try {
    const zip = await JSZip.loadAsync(await file.arrayBuffer());
    const documentXml = await zip.file('word/document.xml')?.async('text');
    if (!documentXml) return html;
    const xml = new DOMParser().parseFromString(documentXml, 'application/xml');
    const htmlDoc = new DOMParser().parseFromString(html, 'text/html');
    const borderCss = (node?: Element): string => {
      if (!node) return '';
      const edge = Array.from(node.children).find((item) => !['nil','none'].includes(item.getAttribute('w:val') || ''));
      if (!edge) return '';
      return Math.max(1, Number(edge.getAttribute('w:sz') || 6) / 8) + 'px solid #' + (edge.getAttribute('w:color') || '64748B');
    };
    const xmlTables = Array.from(xml.getElementsByTagName('w:tbl'));
    const htmlTables = Array.from(htmlDoc.body.querySelectorAll('table'));
    xmlTables.forEach((table, index) => {
      const target = htmlTables[index];
      if (!target) return;
      const border = borderCss(table.getElementsByTagName('w:tblBorders')[0]);
      if (border) { target.style.borderCollapse = 'collapse'; target.style.border = border; }
      const xmlCells = Array.from(table.getElementsByTagName('w:tc'));
      const htmlCells = Array.from(target.querySelectorAll('td,th'));
      xmlCells.forEach((cell, cellIndex) => {
        const targetCell = htmlCells[cellIndex];
        if (!targetCell) return;
        const properties = cell.getElementsByTagName('w:tcPr')[0];
        const fill = properties?.getElementsByTagName('w:shd')[0]?.getAttribute('w:fill');
        if (fill && fill !== 'auto') targetCell.style.backgroundColor = '#' + fill;
        const border = borderCss(properties?.getElementsByTagName('w:tcBorders')[0]);
        if (border) targetCell.style.border = border;
        targetCell.style.padding = targetCell.style.padding || '6px';
      });
    });
    const xmlParagraphs = Array.from(xml.getElementsByTagName('w:p'));
    const htmlParagraphs = Array.from(htmlDoc.body.querySelectorAll('p'));
    xmlParagraphs.forEach((paragraph, index) => {
      const target = htmlParagraphs[index];
      if (!target) return;
      const properties = paragraph.getElementsByTagName('w:pPr')[0];
      const border = borderCss(properties?.getElementsByTagName('w:pBdr')[0]);
      if (border) target.style.border = border;
      const fill = properties?.getElementsByTagName('w:shd')[0]?.getAttribute('w:fill');
      if (fill && fill !== 'auto') target.style.backgroundColor = '#' + fill;
      if (border || fill) target.style.padding = target.style.padding || '8px';
    });
    const pageSection = xml.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'sectPr')[0];
    const pageBorders = pageSection?.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'pgBorders')[0];
    const borderEdge = pageBorders ? Array.from(pageBorders.children).find((edge) => !['nil','none'].includes(edge.getAttribute('w:val') || '')) : undefined;
    const borderKind = borderEdge?.getAttribute('w:val') || 'single';
    const borderStyle = /threeDEngrave/i.test(borderKind) ? 'ridge' : /threeDEmboss/i.test(borderKind) ? 'groove' : borderKind === 'double' ? 'double' : 'solid';
    const borderSize = Math.max(1, Number(borderEdge?.getAttribute('w:sz') || 8) / 4) + 'px';
    const borderColor = borderEdge?.getAttribute('w:color') && borderEdge.getAttribute('w:color') !== 'auto' ? '#' + borderEdge.getAttribute('w:color') : '#333333';
    const pageBorderCss = pageBorders ? `border:${borderSize} ${borderStyle} ${borderColor};` : 'border:1px solid #cbd5e1;';
    const textBoxes = Array.from(xml.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'txbxContent'));
    const furnitureHtml = textBoxes.map((box, index) => {
      const text = Array.from(box.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 't')).map((node) => node.textContent || '').join('').trim();
      if (!text) return '';
      let shape: Element | null = box;
      while (shape && !['shape','wsp'].includes(shape.localName.toLowerCase())) shape = shape.parentElement;
      const rawStyle = shape?.getAttribute('style') || '';
      const readMeasure = (name: string, fallback: number) => {
        const match = rawStyle.match(new RegExp('(?:^|;)\\s*' + name + '\\s*:\\s*(-?[\\d.]+)pt', 'i'));
        return match ? Number(match[1]) * 1.333 : fallback;
      };
      const width = Math.max(72, Math.min(420, readMeasure('width', 150)));
      const height = Math.max(60, Math.min(900, readMeasure('height', 420)));
      const left = readMeasure('margin-left', 0);
      const top = readMeasure('margin-top', 70);
      const paragraphs = Array.from(box.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'p'))
        .map((paragraph) => Array.from(paragraph.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 't')).map((node) => node.textContent || '').join('').trim())
        .filter(Boolean);
      const inner = (paragraphs.length ? paragraphs : [text]).map((line) => '<p>' + escapeHtml(line) + '</p>').join('');
      return '<aside data-template-furniture="' + index + '" style="position:absolute;left:' + Math.max(0, left + 12) + 'px;top:' + Math.max(0, top) + 'px;width:' + width + 'px;min-height:' + height + 'px;box-sizing:border-box;border:1px solid #222;background:#fff;padding:8px 6px;z-index:2;overflow:hidden;font-size:10px;line-height:1.5;text-align:center">' + inner + '</aside>';
    }).join('');
    const pagePadding = pageSection?.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'pgMar')[0];
    const topMargin = Number(pagePadding?.getAttribute('w:top') || 720) / 20;
    const rightMargin = Number(pagePadding?.getAttribute('w:right') || 720) / 20;
    const bottomMargin = Number(pagePadding?.getAttribute('w:bottom') || 720) / 20;
    const leftMargin = Number(pagePadding?.getAttribute('w:left') || 720) / 20;
    return '<div class="amin-word-template-page" style="position:relative;box-sizing:border-box;min-height:1050px;padding:' + topMargin + 'px ' + rightMargin + 'px ' + bottomMargin + 'px ' + leftMargin + 'px;' + pageBorderCss + 'background:#fff;overflow:hidden">' + furnitureHtml + '<div style="position:relative;z-index:1">' + htmlDoc.body.innerHTML + '</div></div>';
  } catch { return html; }
};

type EditorTemplateKind = 'memo' | 'petition' | 'announcement' | 'other';
interface EditorTemplatePreview {
  kind: EditorTemplateKind;
  officeText: string;
  basmala: string;
  title: string;
  bodyHtml: string;
}
const readEditorStorage = (key: string): string => {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
};

export const SmartDocumentEditor: React.FC<SmartDocumentEditorProps> = ({ userId, officeName = 'المستشار القانوني', theme, initialDocument, onOpenDrafting, onOpenVault }) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const paperWorkspaceRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const referenceInputRef = useRef<HTMLInputElement>(null);
  const learnedTemplateInputRef = useRef<HTMLInputElement>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const storageKey = `amin_smart_document_editor_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const [title, setTitle] = useState('مستند قانوني جديد');
  const [command, setCommand] = useState('');
  const [referenceText, setReferenceText] = useState('');
  const [referenceName, setReferenceName] = useState('');
  const [selectedText, setSelectedText] = useState('');
  const [isApplying, setIsApplying] = useState(false);
  const [finalReviewStatus, setFinalReviewStatus] = useState<'idle' | 'running' | 'success' | 'error'>('idle');
  const [geminiResult, setGeminiResult] = useState('');
  const [pendingCommand, setPendingCommand] = useState('');
  const [documentRevisions, setDocumentRevisions] = useState<Array<{ id: string; command: string; createdAt: string; html: string }>>(() => {
    try {
      const saved = localStorage.getItem(storageKey + '_revisions');
      return saved ? JSON.parse(saved) : [];
    } catch { return []; }
  });
  const [pendingWasSelection, setPendingWasSelection] = useState(false);
  const [notice, setNotice] = useState('');
  const [fontFamily, setFontFamily] = useState('Traditional Arabic');
  const [fontSize, setFontSize] = useState('18px');
  const [wordTemplates, setWordTemplates] = useState<LegalDocTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState(() => readEditorStorage(storageKey + '_template'));
  const [approvedTemplateId, setApprovedTemplateId] = useState(() => readEditorStorage(storageKey + '_template_approved'));
  const [templatePreview, setTemplatePreview] = useState<EditorTemplatePreview | null>(null);
  const [isLoadingTemplate, setIsLoadingTemplate] = useState(false);
  const [sidebarSubject, setSidebarSubject] = useState(() => readEditorStorage(storageKey + '_sidebar_subject'));
  const [sidebarSession, setSidebarSession] = useState(() => readEditorStorage(storageKey + '_sidebar_session'));
  const [sidebarRole, setSidebarRole] = useState(() => readEditorStorage(storageKey + '_sidebar_role'));
  const [paperZoom, setPaperZoom] = useState(0.38);
  const [fitPaperZoom, setFitPaperZoom] = useState(0.38);
  const [showRuler, setShowRuler] = useState(true);
  const [showPageGuides, setShowPageGuides] = useState(true);
  const [pageMarginCm, setPageMarginCm] = useState(2.5);
  const [firstLineIndentCm, setFirstLineIndentCm] = useState(0);
  const [paragraphStartCm, setParagraphStartCm] = useState(0);
  const [paragraphEndCm, setParagraphEndCm] = useState(0);
  const [formatPainterStyle, setFormatPainterStyle] = useState<React.CSSProperties | null>(null);
  const [formatPainterActive, setFormatPainterActive] = useState(false);
  const [lineSpacing, setLineSpacing] = useState('2');
  const [pageCount, setPageCount] = useState(1);
  const [editorContentRevision, setEditorContentRevision] = useState(0);

  useEffect(() => {
    const workspace = paperWorkspaceRef.current;
    if (!workspace) return;
    const updateFit = () => {
      const availableWidth = Math.max(280, workspace.clientWidth - 8);
      const nextZoom = Math.min(1.5, Math.max(0.25, availableWidth / 794));
      setFitPaperZoom(Number(nextZoom.toFixed(3)));
    };
    updateFit();
    const observer = new ResizeObserver(updateFit);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);

  const persistHtml = () => {
    const html = editorRef.current?.innerHTML || '';
    setPageCount(Math.max(1, Math.ceil((editorRef.current?.scrollHeight || 1123) / 1143)));
    setEditorContentRevision((revision) => revision + 1);
    try {
      localStorage.setItem(storageKey, html);
      localStorage.setItem(storageKey + '_template', selectedTemplateId);
      localStorage.setItem(storageKey + '_sidebar_subject', sidebarSubject);
      localStorage.setItem(storageKey + '_sidebar_session', sidebarSession);
      localStorage.setItem(storageKey + '_sidebar_role', sidebarRole);
    } catch {}
    return html;
  };

  useEffect(() => {
    if (!editorRef.current) return;
    if (initialDocument.revision) {
      editorRef.current.innerHTML = textToHtml(initialDocument.content || '');
      setTitle(initialDocument.title || 'مستند قضائي');
      persistHtml();
    } else {
      try { editorRef.current.innerHTML = localStorage.getItem(storageKey) || '<p><br></p>'; }
      catch { editorRef.current.innerHTML = '<p><br></p>'; }
    }
  }, [initialDocument.revision, storageKey]);

  useEffect(() => {
    let active = true;
    void getLegalDocTemplates(userId).then((templates) => {
      if (active) setWordTemplates(templates);
    }).catch((error) => console.warn('Could not load saved Word templates in the document editor:', error));
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (!selectedTemplateId) {
      setTemplatePreview(null);
      return;
    }
    let active = true;
    const loadPreview = async () => {
      setIsLoadingTemplate(true);
      setTemplatePreview(null);
      try {
        const template = await getLegalDocTemplate(selectedTemplateId, userId);
        if (!template) throw new Error('القالب المختار غير موجود في خزينة هذا المتصفح. افتح الخزينة وأعد حفظه.');
        const zip = await JSZip.loadAsync(template.blob);
        const xmlText = await zip.file('word/document.xml')?.async('text');
        if (!xmlText) throw new Error('ملف القالب لا يحتوي على بنية Word قابلة للمعاينة.');
        const xml = new DOMParser().parseFromString(xmlText, 'application/xml');
        if (xml.getElementsByTagName('parsererror').length) throw new Error('تعذر قراءة بنية ملف القالب.');
        const wNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
        const allText = Array.from(xml.getElementsByTagNameNS(wNs, 't')).map((node) => node.textContent || '').join(' ');
        const templateLabel = [template.workType, template.title, template.fileName].join(' ');
        const kind: EditorTemplateKind = /إعلان|اعلان|إنذار|انذار/.test(templateLabel)
          ? 'announcement'
          : /صحيف/.test(templateLabel)
            ? 'petition'
            : /مذكر|دفاع/.test(templateLabel)
              ? 'memo'
              : 'other';
        const converted = await mammoth.convertToHtml({ arrayBuffer: await template.blob.arrayBuffer() });
        const enrichedHtml = await enrichDocxLayout(template.blob, converted.value || '');
        const bodyHtml = sanitizeDocumentHtml(enrichedHtml);
        if (!active) return;
        setTemplatePreview({
          kind,
          officeText: officeName || 'مكتب المحامي',
          basmala: allText.includes('بسم الله الرحمن الرحيم') ? 'بسم الله الرحمن الرحيم' : 'بسم الله الرحمن الرحيم',
          title: template.title,
          bodyHtml,
        });
        try { localStorage.setItem(storageKey + '_template', selectedTemplateId); } catch {}
        setNotice('تم تحميل القالب الأصلي. ستظل ترويسته وهوامشه وجداوله وتصميمه محفوظة في ملف Word النهائي؛ النص الذي تكتبه هنا سيحل محل متن النموذج القديم فقط. المعاينة هنا تقريبية.');
      } catch (error: any) {
        if (active) {
          setTemplatePreview(null);
          setNotice(error?.message || 'تعذر معاينة قالب Word المختار.');
        }
      } finally {
        if (active) setIsLoadingTemplate(false);
      }
    };
    void loadPreview();
    return () => { active = false; };
  }, [selectedTemplateId, userId, storageKey, officeName]);

  const runFormat = (commandName: string, value?: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    if (savedRangeRef.current && editor.contains(savedRangeRef.current.commonAncestorContainer)) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(savedRangeRef.current);
    }
    document.execCommand(commandName, false, value);
    persistHtml();
  };

  const selectDocumentText = () => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    savedRangeRef.current = range.cloneRange();
    setSelectedText(selection?.toString().trim() || '');
  };

  const copyFormatToPainter = () => {
    const editor = editorRef.current;
    const range = savedRangeRef.current;
    if (!editor || !range || !editor.contains(range.commonAncestorContainer)) { setNotice('حدد نصاً منسقاً أولاً ثم اضغط فرشاة التنسيق.'); return; }
    const node = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer as Element : range.startContainer.parentElement;
    const source = node?.closest('span, p, div, h1, h2, h3, li') as HTMLElement | null;
    if (!source || !editor.contains(source)) return;
    const computed = window.getComputedStyle(source);
    setFormatPainterStyle({ fontFamily: computed.fontFamily, fontSize: computed.fontSize, fontWeight: computed.fontWeight, fontStyle: computed.fontStyle, color: computed.color, backgroundColor: computed.backgroundColor, textDecoration: computed.textDecoration, textAlign: computed.textAlign, lineHeight: computed.lineHeight });
    setFormatPainterActive(true);
    setNotice('تم نسخ التنسيق. حدد النص الآخر ثم اضغط فرشاة التنسيق.');
  };

  const applyFormatPainter = () => {
    const editor = editorRef.current; const range = savedRangeRef.current;
    if (!editor || !range || !formatPainterStyle || !editor.contains(range.commonAncestorContainer) || range.collapsed) { setNotice('حدد النص المراد تنسيقه أولاً.'); return; }
    const selection = window.getSelection(); if (!selection) return;
    editor.focus(); selection.removeAllRanges(); selection.addRange(range);
    const wrapper = document.createElement('span');
    const textStyle = { ...formatPainterStyle };
    const paragraphStyle = { textAlign: textStyle.textAlign, lineHeight: textStyle.lineHeight };
    delete (textStyle as any).textAlign;
    delete (textStyle as any).lineHeight;
    Object.assign(wrapper.style, textStyle);
    try {
      const contents = range.extractContents();
      wrapper.appendChild(contents);
      range.insertNode(wrapper);
      const block = wrapper.parentElement?.closest('p, div, li, h1, h2, h3') as HTMLElement | null;
      if (block && editor.contains(block)) Object.assign(block.style, paragraphStyle);
      const next = document.createRange();
      next.selectNodeContents(wrapper);
      selection.removeAllRanges();
      selection.addRange(next);
      savedRangeRef.current = next.cloneRange();
      persistHtml();
      setFormatPainterActive(false);
      setNotice('تم تطبيق تنسيق الخط والفقرة على النص المحدد.');
    } catch {
      setNotice('تعذر تطبيق التنسيق على هذا التحديد. حدد نصاً داخل فقرة واحدة ثم حاول مرة أخرى.');
    }
  };

  const handleFormatPainter = () => { if (formatPainterActive && formatPainterStyle) applyFormatPainter(); else copyFormatToPainter(); };
  const applyTemplatePreview = () => {
    if (!selectedTemplateId || isLoadingTemplate) return;
    // Approval authorizes export of this exact stored DOCX. The HTML preview is
    // informational only and is never treated as the source of the Word file.
    setApprovedTemplateId(selectedTemplateId);
    try { localStorage.setItem(storageKey + '_template_approved', selectedTemplateId); } catch {}
    const selectedTitle = templatePreview?.title || wordTemplates.find((item) => item.id === selectedTemplateId)?.title || 'القالب المختار';
    setNotice('تم اعتماد قالب «' + selectedTitle + '» للتصدير. سيُستخدم ملف DOCX الأصلي نفسه؛ المعاينة المرئية تقريبية ولا تُغيّر ملف Word.');
  };

  const insertPageBreak = () => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const breakNode = document.createElement('div');
    breakNode.setAttribute('data-page-break', 'true');
    breakNode.style.cssText = 'break-before:page;page-break-before:always;height:24px;margin:18px 0;border-top:2px dashed #94a3b8;';
    breakNode.innerHTML = '<br>';
    if (range && editor.contains(range.commonAncestorContainer)) {
      range.deleteContents();
      range.insertNode(breakNode);
    } else {
      editor.appendChild(breakNode);
    }
    persistHtml();
  };

  const captureSelection = () => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const anchorInside = editor.contains(selection.anchorNode);
    const focusInside = editor.contains(selection.focusNode);
    if (!anchorInside || !focusInside || range.collapsed) return;
    savedRangeRef.current = range.cloneRange();
    setSelectedText(selection.toString().trim());
  };

  useEffect(() => {
    const syncEditorSelection = () => {
      const editor = editorRef.current;
      const selection = window.getSelection();
      if (!editor || !selection || !selection.rangeCount || selection.isCollapsed) return;
      if (!editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) return;
      savedRangeRef.current = selection.getRangeAt(0).cloneRange();
      setSelectedText(selection.toString().trim());
    };
    document.addEventListener('selectionchange', syncEditorSelection);
    return () => document.removeEventListener('selectionchange', syncEditorSelection);
  }, []);

  const importWord = async (file: File) => {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const result = await mammoth.convertToHtml({ arrayBuffer });
      if (!editorRef.current) return;
      editorRef.current.innerHTML = result.value || '<p><br></p>';
      setDocumentRevisions([]);
      try { localStorage.removeItem(storageKey + '_revisions'); } catch {}
      setSelectedTemplateId('');
      setTitle(file.name.replace(/\.docx$/i, ''));
      persistHtml();
      try { localStorage.setItem(storageKey + '_template', ''); } catch {}
      setNotice('تم استيراد ملف Word. راجع التنسيق قبل الاعتماد.');
    } catch (error: any) {
      setNotice(error?.message || 'تعذر قراءة ملف Word.');
    }
  };

  const importReference = async (file: File) => {
    try {
      let text = '';
      if (/\.docx$/i.test(file.name)) {
        const result = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() });
        const structuredHtml = await enrichDocxLayout(file, result.value || '');
        const layoutHtml = sanitizeDocumentHtml(structuredHtml);
        text = '[النص المستخرج من النموذج المرجعي]\n' + htmlToText(layoutHtml) + '\n\n[بنية النموذج وتنسيقه بصيغة HTML]\n' + layoutHtml;
      } else if (/\.(txt|md)$/i.test(file.name)) {
        text = await file.text();
      } else {
        throw new Error('المستند المرجعي المدعوم حالياً: DOCX أو TXT أو MD.');
      }
      setReferenceText(text.slice(0, 120000));
      setReferenceName(file.name);
      setNotice('تم إرفاق النموذج المرجعي بنصه وبنيته وتنسيقه المتاحين للتحليل.');
    } catch (error: any) {
      setNotice(error?.message || 'تعذر قراءة المستند المرجعي.');
    }
  };

  const learnFromWordTemplate = async (file: File) => {
    if (!/\.docx$/i.test(file.name)) {
      setNotice('للتعلّم من التصميم الكامل، ارفع ملف Word بصيغة DOCX وليس PDF أو صورة.');
      return;
    }
    setIsLoadingTemplate(true);
    setNotice('جارٍ تحليل بنية ملف Word وحفظه كمستند استرشادي أصلي...');
    try {
      const arrayBuffer = await file.arrayBuffer();
      const extracted = await mammoth.extractRawText({ arrayBuffer });
      const saved = await saveLegalDocTemplate(file, userId, extracted.value || '');
      if (!saved) throw new Error('تعذر حفظ المستند الاسترشادي.');
      const templates = await getLegalDocTemplates(userId);
      setWordTemplates(templates);
      setSelectedTemplateId(saved.id);
      try { localStorage.setItem(storageKey + '_template', saved.id); } catch {}
      setNotice('تم حفظ المستند الاسترشادي الأصلي. سيُستخدم ملف Word نفسه كأساس للتصدير، مع استبدال المتن الجديد والإبقاء على عناصر التصميم التي يدعمها ملف القالب.');
    } catch (error: any) {
      setNotice(error?.message || 'تعذر تحليل المستند الاسترشادي أو حفظه.');
    } finally {
      setIsLoadingTemplate(false);
    }
  };

  const replaceSelection = (replacement: string, wasSelection: boolean): boolean => {
    const editor = editorRef.current;
    const range = savedRangeRef.current;
    if (editor && range && editor.contains(range.commonAncestorContainer)) {
      range.deleteContents();
      const fragment = document.createRange().createContextualFragment(resultHtml(replacement));
      range.insertNode(fragment);
      savedRangeRef.current = null;
    } else if (editor && !wasSelection) {
      editor.innerHTML = resultHtml(replacement);
    } else {
      setNotice('لم نطبق التعديل لأن موضع النص المحدد لم يعد صالحاً. أعد تحديد الفقرة ثم حاول مرة أخرى.');
      return false;
    }
    persistHtml();
    setSelectedText('');
    return true;
  };

  const applyGemini = async (commandOverride?: string) => {
    const activeCommand = commandOverride ?? command;
    const editor = editorRef.current;
    const currentText = htmlToText(editor?.innerHTML || '');
    if (!currentText && !referenceText) {
      setNotice('اكتب مستنداً أو أرفق مستنداً مرجعياً أولاً.');
      return;
    }
    if (!activeCommand.trim()) {
      setNotice('اكتب أمر Gemini المطلوب تنفيذه.');
      return;
    }
    const targetText = selectedText.trim() || savedRangeRef.current?.toString().trim() || '';
    setPendingWasSelection(Boolean(targetText));
    setPendingCommand(activeCommand);
    setGeminiResult('');
    const isFinalReview = Boolean(commandOverride);
    if (isFinalReview) setFinalReviewStatus('running');
    setIsApplying(true);
    setNotice(isFinalReview ? 'تم إرسال طلب المراجعة النهائية إلى Gemini، وجارٍ التنفيذ...' : 'جارٍ تنفيذ الأمر بواسطة Gemini...');
    try {
      const result = await editLegalDocumentWithGemini({
        documentText: currentText,
        command: activeCommand,
        selectedText: targetText,
        referenceText,
        userId,
      }, (chunk) => setGeminiResult((previous) => previous + chunk));
      if (!result.trim()) throw new Error('لم يصل تعديل صالح من Gemini.');
      setGeminiResult(result.trim());
      if (isFinalReview) setFinalReviewStatus('success');
      setNotice(isFinalReview ? 'انتهت مراجعة Gemini بنجاح. النتيجة ظاهرة أدناه ولم تُعتمد على المستند بعد.' : 'اكتملت نتيجة Gemini. راجعها أدناه ثم اختر اعتماد التعديل أو رفضه؛ المستند الأصلي لم يتغير بعد.');
    } catch (error: any) {
      if (isFinalReview) setFinalReviewStatus('error');
      setNotice(error?.message || 'تعذر تنفيذ أمر Gemini.');
    } finally {
      setIsApplying(false);
    }
  };

  const newDocument = () => {
    if (editorRef.current) editorRef.current.innerHTML = '<p><br></p>';
    setDocumentRevisions([]);
    try { localStorage.removeItem(storageKey + '_revisions'); } catch {}
    setTitle('مستند قانوني جديد');
    setSelectedTemplateId('');
    setSidebarSubject('');
    setSidebarSession('');
    setSidebarRole('');
    setReferenceName('');
    setReferenceText('');
    setGeminiResult('');
    setFinalReviewStatus('idle');
    setSelectedText('');
    savedRangeRef.current = null;
    setNotice('تم فتح مستند فارغ.');
    persistHtml();
    try { localStorage.setItem(storageKey + '_template', ''); localStorage.setItem(storageKey + '_sidebar_subject', ''); localStorage.setItem(storageKey + '_sidebar_session', ''); localStorage.setItem(storageKey + '_sidebar_role', ''); } catch {}
  };

  const insertShape = (kind: 'box' | 'line' | 'note') => {
    const snippets: Record<typeof kind, string> = {
      box: '<div data-legal-shape="box" style="border:1.5px solid #475569;padding:14px;margin:12px 0;min-height:48px;text-align:right;">اكتب داخل الإطار</div>',
      line: '<div data-legal-shape="line" style="border-bottom:2px solid #475569;height:12px;margin:12px 0;">──────────────</div>',
      note: '<div data-legal-shape="note" style="border:1px solid #d97706;background:#fffbeb;padding:12px;margin:12px 0;text-align:right;">ملاحظة أو تنبيه</div>',
    };
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    if (savedRangeRef.current && editor.contains(savedRangeRef.current.commonAncestorContainer)) {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(savedRangeRef.current);
    }
    document.execCommand('insertHTML', false, snippets[kind]);
    savedRangeRef.current = null;
    setSelectedText('');
    persistHtml();
  };

  const acceptGeminiResult = () => {
    if (!geminiResult.trim()) return;
    const applied = replaceSelection(geminiResult.trim(), pendingWasSelection);
    if (applied) {
      const afterHtml = editorRef.current?.innerHTML || '';
      const revision = {
        id: `revision_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        command: pendingCommand || command || 'تعديل على المستند',
        createdAt: new Date().toISOString(),
        html: afterHtml,
      };
      setDocumentRevisions((previous) => {
        const next = [...previous, revision].slice(-30);
        try { localStorage.setItem(storageKey + '_revisions', JSON.stringify(next)); } catch {}
        return next;
      });
      setGeminiResult('');
      setCommand('');
      setNotice(pendingWasSelection
        ? 'تم اعتماد التعديل على الجزء المحدد وحفظ نسخة في سجل التعديلات. يمكنك الآن طلب تعديل جديد على النسخة الحالية.'
        : 'تم اعتماد التعديل على المستند الحالي وحفظ نسخة في سجل التعديلات. يمكنك الآن طلب تعديلات أخرى على آخر نسخة.');
    }
  };

  const restoreRevision = (revisionHtml: string) => {
    if (!editorRef.current) return;
    editorRef.current.innerHTML = revisionHtml || '<p><br></p>';
    persistHtml();
    setGeminiResult('');
    setNotice('تمت استعادة النسخة المختارة. أي طلب جديد سيُنفذ على هذه النسخة الحالية.');
  };

  const shell = theme === 'warm-light'
    ? 'bg-white text-slate-900 border-slate-200'
    : 'bg-[#0f172a] text-slate-100 border-slate-700';
  const field = theme === 'warm-light'
    ? 'bg-white border-slate-300 text-slate-900 placeholder:text-slate-400'
    : 'bg-slate-950 border-slate-700 text-slate-100 placeholder:text-slate-500';

  return (
    <div className="w-full max-w-none space-y-4 px-0 py-4 sm:px-2" dir="rtl">
      <style>{`
        #amin-document-paper-content,
        #amin-document-paper-content *,
        #amin-gemini-paper-content,
        #amin-gemini-paper-content * {
          color: #000000 !important;
          -webkit-text-fill-color: #000000 !important;
          opacity: 1 !important;
          visibility: visible !important;
          mix-blend-mode: normal !important;
          text-shadow: none !important;
        }
      `}</style>
      <section className={`rounded-2xl border p-4 shadow-lg ${shell}`}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-black sm:text-xl"><FileTextIcon /> محرر المستندات الذكي <span className="rounded-md bg-amber-100 px-2 py-1 text-[10px] font-bold text-amber-900">Word + Gemini</span></h2>
            <p className="mt-1 text-xs text-slate-500">حرّر يدوياً، أو حدّد جزءاً واطلب تعديله، أو أرفق نموذجاً مرجعياً.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={newDocument} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold"><FilePlus2 size={15}/> مستند جديد</button>
            <button type="button" onClick={() => fileInputRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-700 px-3 py-2 text-xs font-bold text-white"><FileUp size={15}/> استيراد Word</button>

            {onOpenDrafting && <button type="button" onClick={onOpenDrafting} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 px-3 py-2 text-xs font-bold"><ArrowRight size={15}/> الصياغة القانونية</button>}
          </div>
        </div>
        <input ref={fileInputRef} type="file" accept=".docx" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importWord(file); event.currentTarget.value = ''; }}/>
        <div className={`mt-4 flex flex-wrap items-center gap-2 rounded-xl border p-3 ${theme === 'warm-light' ? 'border-slate-300 bg-slate-100' : 'border-slate-600 bg-slate-800'}`}>
          <label className="text-xs font-black" htmlFor="smart-editor-word-template">قالب المستند:</label>
          <select id="smart-editor-word-template" value={selectedTemplateId} onChange={(event) => { setSelectedTemplateId(event.target.value); setApprovedTemplateId(''); try { localStorage.setItem(storageKey + '_template', event.target.value); localStorage.removeItem(storageKey + '_template_approved'); } catch {} }} className={`min-w-0 flex-1 rounded-lg border px-3 py-2 text-xs ${field}`}>
            <option value="">مستند عادي بدون قالب</option>
            {wordTemplates.map((template) => <option key={template.id} value={template.id}>{template.title} — {template.workType}</option>)}
          </select>
          {isLoadingTemplate && <span className="text-xs text-amber-500">جارٍ تجهيز المعاينة...</span>}
          {selectedTemplateId && templatePreview && <span className="w-full text-[11px] leading-5 text-emerald-600">القالب المختار: {templatePreview.title}. سيُحفظ تصميمه الأصلي وترويسته وهوامشه كما هي في ملف Word النهائي.</span>}
          {!wordTemplates.length && <div className="flex w-full flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500"><span>لا توجد قوالب Word محفوظة في خزينة هذا المتصفح بعد.</span>{onOpenVault && <button type="button" onClick={onOpenVault} className="rounded-lg border border-amber-500/50 px-3 py-1.5 font-bold text-amber-600">فتح خزينة القوالب</button>}</div>}
        </div>
        {selectedTemplateId && (
          <section className={`mt-3 rounded-xl border p-3 ${theme === 'warm-light' ? 'border-slate-300 bg-slate-50' : 'border-slate-600 bg-slate-900'}`}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-black">معاينة القالب المختار: {templatePreview?.title || wordTemplates.find((item) => item.id === selectedTemplateId)?.title || 'القالب المختار'}</div>
                <p className="mt-1 text-[11px] text-slate-500">معاينة تقريبية لمحتوى القالب. ملف Word النهائي سيستخدم ملف DOCX الأصلي نفسه، بما فيه الترويسة والهوامش والإطارات والجداول والرأس والتذييل.</p>
              </div>
              <button type="button" disabled={isLoadingTemplate || !selectedTemplateId} onClick={applyTemplatePreview} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white disabled:cursor-not-allowed disabled:opacity-50">{approvedTemplateId === selectedTemplateId && selectedTemplateId ? "تم اعتماد القالب ✓" : "اعتماد القالب للتصدير"}</button>
            </div>
            {templatePreview?.bodyHtml ? (
              <div className="max-h-[560px] overflow-auto rounded-lg bg-[#e9edf2] p-3" dir="rtl">
                <div className="mx-auto min-h-[1123px] w-full max-w-[794px] border border-slate-400 bg-white p-8 text-right text-black shadow-xl" style={{ fontFamily, fontSize, lineHeight: lineSpacing }}>
                  <div contentEditable={false} aria-label="معاينة تقريبية للقالب" data-preview-revision={editorContentRevision} dangerouslySetInnerHTML={{ __html: approvedTemplateId === selectedTemplateId ? buildAppliedTemplatePreview(templatePreview.bodyHtml, editorRef.current?.innerHTML || '') : templatePreview.bodyHtml }} className="min-h-[1040px] outline-none"/>
                </div>
              </div>
            ) : (
              <p className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs leading-6 text-amber-900">تعذر إنشاء معاينة مرئية أمينة لهذا القالب. لن نمنع تحميل ملف Word الأصلي بسبب فشل المعاينة؛ بعد الاعتماد سيُجرى الإحلال داخل DOCX مباشرة.</p>
            )}
          </section>
        )}
        <div className={`mt-3 flex flex-wrap items-center gap-2 rounded-xl border p-2 ${theme === 'warm-light' ? 'border-amber-300 bg-amber-50' : 'border-amber-700 bg-slate-900'}`}>
          <button type="button" title="فرشاة التنسيق" onMouseDown={(event) => event.preventDefault()} onClick={handleFormatPainter} className={`rounded-lg border px-3 py-2 text-xs font-black ${formatPainterActive ? 'border-amber-500 bg-amber-200 text-amber-950' : 'border-amber-500 bg-white text-amber-900'}`}>🖌 فرشاة التنسيق</button>
          <button type="button" title="تحديد محتوى المستند فقط دون الصفحة والهوامش" onClick={selectDocumentText} className="rounded-lg border border-slate-400 bg-white px-3 py-2 text-xs font-bold text-slate-900">تحديد محتوى المستند</button>
          <span className="text-[11px] text-slate-600">{formatPainterActive ? 'الفرشاة جاهزة — حدد النص الهدف واضغط الفرشاة' : 'فرشاة التنسيق خارج القوائم'}</span>
        </div>
        <div className={`mt-4 flex flex-wrap items-center gap-2 rounded-xl border p-2 ${theme === 'warm-light' ? 'border-slate-300 bg-slate-100' : 'border-slate-600 bg-slate-800'}`}>
          <button type="button" title="عريض" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('bold')} className={`rounded-md border p-2 ${theme === 'warm-light' ? 'border-slate-300 bg-white text-slate-900 hover:bg-slate-200' : 'border-slate-500 bg-slate-900 text-slate-100 hover:bg-slate-700'}`}><Bold size={16}/></button>
          <button type="button" title="مائل" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('italic')} className="rounded-md border bg-white p-2 text-slate-800"><Italic size={16}/></button>
          <button type="button" title="عنوان" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('formatBlock', 'h2')} className="rounded-md border bg-white p-2 text-slate-800"><Heading2 size={16}/></button>
          <button type="button" title="محاذاة لليمين" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyRight')} className="rounded-md border bg-white p-2 text-slate-800"><AlignRight size={16}/></button>
          <button type="button" title="توسيط" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyCenter')} className="rounded-md border bg-white p-2 text-slate-800"><AlignCenter size={16}/></button>
          <button type="button" title="ضبط" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyFull')} className="rounded-md border bg-white p-2 text-slate-800"><AlignJustify size={16}/></button>
          <button type="button" title="قائمة نقطية" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertUnorderedList')} className="rounded-md border bg-white p-2 text-slate-800"><List size={16}/></button>
          <button type="button" title="قائمة مرقمة" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertOrderedList')} className="rounded-md border bg-white p-2 text-slate-800"><ListOrdered size={16}/></button>
          <button type="button" title="تسطير" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('underline')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">U̲</button>
          <button type="button" title="يتوسطه خط" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('strikeThrough')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">S̶</button>
          <button type="button" title="تمييز النص" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('hiliteColor', '#fff2a8')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">تمييز</button>
          <button type="button" title="لون النص" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('foreColor', '#9f1239')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">لون</button>
          <button type="button" title="حرف سفلي" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('subscript')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">x₂</button>
          <button type="button" title="حرف علوي" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('superscript')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">x²</button>
          <button type="button" title="إزالة التنسيق" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('removeFormat')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">إزالة التنسيق</button>
          <button type="button" title="محاذاة لليسار" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyLeft')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">يسار</button>
          <button type="button" title="زيادة المسافة البادئة" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('indent')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">زيادة المسافة</button>
          <button type="button" title="تقليل المسافة البادئة" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('outdent')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">تقليل المسافة</button>
          <button type="button" title="إدراج جدول 2×2" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertHTML', '<table><tbody><tr><td> </td><td> </td></tr><tr><td> </td><td> </td></tr></tbody></table><p><br></p>')} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">جدول</button>
          <button type="button" title="فاصل صفحة" onMouseDown={(e) => e.preventDefault()} onClick={insertPageBreak} className="rounded-md border bg-white px-2 py-2 text-xs font-black text-slate-800">فاصل صفحة</button>
          <select aria-label="نوع الخط" value={fontFamily} onChange={(e) => { setFontFamily(e.target.value); if (savedRangeRef.current) runFormat('fontName', e.target.value); else if (editorRef.current) { editorRef.current.style.fontFamily = e.target.value; persistHtml(); } }} className={`rounded-md border px-2 py-2 text-xs ${theme === 'warm-light' ? 'border-slate-300 bg-white text-slate-900' : 'border-slate-500 bg-slate-900 text-slate-100'}`}><option>Traditional Arabic</option><option>Arial</option><option>Amiri</option><option>Cairo</option></select>
          <select aria-label="حجم الخط" value={fontSize} onChange={(e) => { setFontSize(e.target.value); const sizeMap: Record<string, string> = { '16px': '3', '18px': '4', '20px': '5', '22px': '6', '24px': '7' }; if (savedRangeRef.current) runFormat('fontSize', sizeMap[e.target.value] || '4'); else if (editorRef.current) { editorRef.current.style.fontSize = e.target.value; persistHtml(); } }} className="rounded-md border bg-white px-2 py-2 text-xs text-slate-900"><option value="16px">16</option><option value="18px">18</option><option value="20px">20</option><option value="22px">22</option><option value="24px">24</option></select>
          <button type="button" title="تراجع" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('undo')} className="rounded-md border bg-white p-2 text-slate-800"><Undo2 size={16}/></button>
          <button type="button" title="إعادة" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('redo')} className="rounded-md border bg-white p-2 text-slate-800"><Redo2 size={16}/></button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertText', 'الديباجة: ')} className={`rounded-md border px-2 py-2 text-xs ${theme === 'warm-light' ? 'border-slate-300 bg-white text-slate-900 hover:bg-slate-200' : 'border-slate-500 bg-slate-900 text-slate-100 hover:bg-slate-700'}`}>إدراج الديباجة</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertText', '\nالطلبات الختامية: ')} className="rounded-md border bg-white px-2 py-2 text-xs text-slate-800">الطلبات الختامية</button>
          <button type="button" title="إدراج إطار" onMouseDown={(e) => e.preventDefault()} onClick={() => insertShape('box')} className={`rounded-md border px-2 py-2 text-xs font-semibold ${theme === 'warm-light' ? 'border-slate-300 bg-white text-slate-900 hover:bg-slate-200' : 'border-slate-500 bg-slate-900 text-slate-100 hover:bg-slate-700'}`}>إطار</button>
          <button type="button" title="إدراج خط فاصل" onMouseDown={(e) => e.preventDefault()} onClick={() => insertShape('line')} className={`rounded-md border px-2 py-2 text-xs font-semibold ${theme === 'warm-light' ? 'border-slate-300 bg-white text-slate-900 hover:bg-slate-200' : 'border-slate-500 bg-slate-900 text-slate-100 hover:bg-slate-700'}`}>خط فاصل</button>
          <button type="button" title="إدراج مربع ملاحظة" onMouseDown={(e) => e.preventDefault()} onClick={() => insertShape('note')} className={`rounded-md border px-2 py-2 text-xs font-semibold ${theme === 'warm-light' ? 'border-amber-400 bg-amber-50 text-amber-950 hover:bg-amber-100' : 'border-amber-500 bg-amber-950 text-amber-100 hover:bg-amber-900'}`}>مربع ملاحظة</button>
        </div>
        <div className={`mt-3 flex flex-wrap items-center gap-3 rounded-xl border p-3 text-xs ${theme === 'warm-light' ? 'border-slate-300 bg-slate-50' : 'border-slate-600 bg-slate-900'}`}>
          <label className="flex items-center gap-2 font-bold">الهامش {selectedTemplateId ? "(من القالب الأصلي)" : "(قابل للتعديل)"}
            <input aria-label="الهامش بالسنتيمتر" disabled={Boolean(selectedTemplateId)} title={selectedTemplateId ? "هامش قالب Word الأصلي محفوظ ولا يتم تغييره هنا" : "تحكم في هامش المستند"} type="range" min="1" max="4" step="0.25" value={pageMarginCm} onChange={(event) => setPageMarginCm(Number(event.target.value))}/>
            <span className="w-8 tabular-nums">{pageMarginCm.toFixed(2)}</span>
          </label>
          <label className="flex items-center gap-2 font-bold">مسافة أول السطر
            <input aria-label="مسافة بادئة لأول السطر" type="range" min="0" max="2" step="0.25" value={firstLineIndentCm} onChange={(event) => setFirstLineIndentCm(Number(event.target.value))}/>
            <span className="w-8 tabular-nums">{firstLineIndentCm.toFixed(2)}</span>
          </label>
          <label className="flex items-center gap-2 font-bold">تباعد السطور
            <select value={lineSpacing} onChange={(event) => setLineSpacing(event.target.value)} className="rounded border bg-white px-2 py-1 text-slate-900"><option value="1.15">مفرد</option><option value="1.5">1.5</option><option value="2">مزدوج</option><option value="2.5">2.5</option></select>
          </label>
          <button type="button" onClick={() => setShowRuler((value) => !value)} className="rounded border px-2 py-1 font-bold">{showRuler ? 'إخفاء المسطرة' : 'إظهار المسطرة'}</button>
          <button type="button" onClick={() => setShowPageGuides((value) => !value)} className="rounded border px-2 py-1 font-bold">{showPageGuides ? 'إخفاء حدود الصفحات' : 'إظهار حدود الصفحات'}</button>
        </div>
        <div className="mt-3">
          <input value={title} onChange={(e) => setTitle(e.target.value)} className={`w-full rounded-lg border px-3 py-2 text-sm font-bold ${field}`} placeholder="عنوان المستند"/>
        </div>
        <div className="mt-3 -mx-4 flex w-[calc(100%+2rem)] flex-wrap items-center justify-between gap-2 rounded-t-xl border border-slate-700 bg-[#202a3b] px-3 py-2 text-white shadow-lg sm:mx-0 sm:w-full">
          <div className="flex items-center gap-2 text-xs font-bold">
            <span className="rounded-md bg-slate-700 px-3 py-2">ورقة مستند بالطول</span>
            <span className="text-slate-300">تكبير وتصغير الورقة</span>
            <span className="rounded-md bg-slate-800 px-2 py-2 text-[11px] font-bold">{pageCount} صفحة تقريباً</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" aria-label="تصغير الورقة" onClick={() => setPaperZoom((value) => Math.max(0.25, Number((value - 0.05).toFixed(2))))} className="h-9 w-9 rounded-md bg-slate-700 text-lg font-black">−</button>
            <span className="min-w-[48px] text-center text-xs font-bold">{Math.round(paperZoom * 100)}%</span>
            <button type="button" aria-label="تكبير الورقة" onClick={() => setPaperZoom((value) => Math.min(1.5, Number((value + 0.05).toFixed(2))))} className="h-9 w-9 rounded-md bg-slate-700 text-lg font-black">+</button>
            <button type="button" onClick={() => setPaperZoom(fitPaperZoom)} className="rounded-md bg-slate-800 px-2 py-2 text-[11px] font-bold">ملاءمة الشاشة</button>
          </div>
        </div>
        <div ref={paperWorkspaceRef} className="-mx-4 w-[calc(100%+2rem)] overflow-x-hidden overflow-y-auto rounded-b-xl border-x border-b border-slate-300 bg-[#e9edf2] p-0 sm:mx-0 sm:w-full sm:p-2" style={{ touchAction: 'pan-y', colorScheme: 'light' }}>
          {showRuler && <div className="relative mx-auto mb-2 h-10 select-none" style={{ width: '100%', maxWidth: '794px', transform: `scale(${paperZoom})`, transformOrigin: 'top center', marginBottom: `${8 * paperZoom}px` }}>
  <div className="absolute inset-x-0 bottom-1 h-6 border border-slate-400 bg-slate-100" dir="ltr">
    {Array.from({ length: 21 }, (_, index) => <div key={index} className="absolute bottom-0 h-full border-l border-slate-400" style={{ left: `${index * 5}%` }}><span className="absolute -top-0.5 left-1 text-[8px] text-slate-600">{index}</span></div>)}
    <input aria-label="بداية السطر والمسافة البادئة" title="اضبط بداية الفقرة" type="range" min="0" max="5" step="0.1" value={paragraphStartCm} onChange={(event) => setParagraphStartCm(Number(event.target.value))} className="absolute right-2 top-0 h-2 w-28 accent-sky-700" />
    <input aria-label="نهاية السطر والمسافة اليمنى" title="اضبط نهاية السطر" type="range" min="0" max="5" step="0.1" value={paragraphEndCm} onChange={(event) => setParagraphEndCm(Number(event.target.value))} className="absolute left-2 top-0 h-2 w-28 accent-emerald-700" />
  </div>
</div>}
          <div style={{ width: '100%', height: `${Math.max(1123, pageCount * 1143) * paperZoom}px`, position: 'relative', overflow: 'visible' }}>
            <div
              className="absolute left-1/2 top-0 min-h-[1123px] w-[794px] overflow-visible border border-slate-400 bg-white text-right text-slate-950 shadow-2xl"
              dir="rtl"
              lang="ar"
              style={{ fontFamily, fontSize, color: '#000000', opacity: 1, visibility: 'visible', WebkitTextFillColor: '#000000', backgroundColor: '#ffffff', colorScheme: 'light', transform: `translateX(-50%) scale(${paperZoom})`, transformOrigin: 'top center', backgroundImage: showPageGuides ? 'repeating-linear-gradient(to bottom, #ffffff 0px, #ffffff 1121px, #94a3b8 1122px, #94a3b8 1124px, #e9edf2 1125px, #e9edf2 1143px)' : 'none', backgroundSize: '100% 1143px' }}
            >
          <div
            ref={editorRef}
            contentEditable={!isApplying}
            suppressContentEditableWarning
            dir="rtl"
            lang="ar"
            onInput={persistHtml}
            onMouseUp={captureSelection}
            onTouchEnd={captureSelection}
            onKeyUp={captureSelection}
            className={`min-h-[1100px] text-right !text-black !opacity-100 [&_*]:!text-black [&_*]:!opacity-100 [&_*]:!visible [&_*]:![-webkit-text-fill-color:#000000] outline-none focus:outline-none ${'mt-4'}`}
            style={{ fontFamily, fontSize, lineHeight: lineSpacing, textIndent: `${firstLineIndentCm}cm`, padding: `${pageMarginCm}cm`, paddingInlineStart: `${paragraphStartCm}cm`, paddingInlineEnd: `${paragraphEndCm}cm`, color: '#000000', opacity: 1, visibility: 'visible', WebkitTextFillColor: '#000000', direction: 'rtl', unicodeBidi: 'plaintext', textAlign: 'right', whiteSpace: 'pre-wrap', backgroundColor: 'transparent', colorScheme: 'light' }}
          />
            </div>
          </div>
        </div>
        <div className="mt-3 flex justify-center">
          <button
            type="button"
            disabled={isApplying || !htmlToText(editorRef.current?.innerHTML || '').trim()}
            onClick={() => void applyGemini('أجرِ مراجعة نهائية شاملة للمستند قبل تقديمه للمحكمة. أعد المستند كاملاً بصيغة HTML منظمة، مع الحفاظ حرفياً على جميع الوقائع والأسماء والتواريخ وأرقام الدعاوى والطلبات والدفوع والاستشهادات القانونية كما وردت، ولا تخترع مادة قانونية أو حكماً أو واقعة ولا تغيّر الموقف القانوني. عالج فقط الأخطاء اللغوية الواضحة والتكرار الحرفي غير المقصود واضطراب ترتيب العناوين والترقيم. لا تكرر عنوان المستند، ولا تفصل حروف الكلمات العربية، واجعل كلمة «ضد» في فقرة مستقلة بمحاذاة الوسط إذا كانت كذلك في بنية المستند. إذا وجدت ملاحظة قانونية جوهرية لا يمكن إصلاحها دون تغيير المعنى، اترك النص كما هو ولا تخمّن. لا تضف مقدمة أو شرحاً خارج نص المستند؛ أخرج النص المنقح كاملاً فقط.')}
            className="inline-flex items-center gap-2 rounded-xl border border-amber-500 px-5 py-3 text-sm font-black text-amber-800 shadow-sm disabled:opacity-50"
          >
            {finalReviewStatus === 'running' ? <Loader2 size={18} className="animate-spin"/> : <Sparkles size={18}/>}
            {finalReviewStatus === 'running' ? 'جارٍ إجراء المراجعة...' : finalReviewStatus === 'success' ? 'اكتملت المراجعة — إعادة المراجعة' : finalReviewStatus === 'error' ? 'تعذرت المراجعة — حاول مجدداً' : 'مراجعة نهائية بـ Gemini'}
          </button>
          <div role="status" aria-live="polite" className={`mt-2 w-full rounded-lg border px-3 py-2 text-xs leading-6 ${finalReviewStatus === 'running' ? 'border-amber-400 bg-amber-50 text-amber-900' : finalReviewStatus === 'success' ? 'border-emerald-400 bg-emerald-50 text-emerald-900' : finalReviewStatus === 'error' ? 'border-rose-400 bg-rose-50 text-rose-900' : 'border-slate-300 bg-slate-50 text-slate-600'}`}>
            {finalReviewStatus === 'running' ? 'تم الضغط وإرسال الطلب. Gemini يعمل الآن؛ سيظهر اكتمال المراجعة هنا وتظهر النتيجة أسفل المحرر.' : finalReviewStatus === 'success' ? 'تمت المراجعة بالفعل. راجع النتيجة أدناه ثم اضغط «اعتماد وإدراج النتيجة» لتطبيقها، أو «رفض النتيجة» للإبقاء على النص الأصلي.' : finalReviewStatus === 'error' ? 'لم تكتمل المراجعة. راجع رسالة الخطأ بالأسفل ثم أعد المحاولة.' : 'لم تبدأ المراجعة بعد. اضغط الزر لبدء مراجعة المستند بواسطة Gemini.'}
          </div>
          <button
            type="button"
            disabled={isLoadingTemplate || (Boolean(selectedTemplateId) && approvedTemplateId !== selectedTemplateId)}
            onClick={() => {
              void exportEditorSnapshotToWord({
                html: editorRef.current?.innerHTML || '',
                baseTitle: title,
                userId,
                officeName,
                pageMarginCm,
                templateId: selectedTemplateId || undefined,
                fontFamily,
                fontSize,
                templateKind: templatePreview?.kind,
                officeText: officeName,
                officeName,
                basmala: templatePreview?.basmala,
                sidebarSubject,
                sidebarSession,
                sidebarRole,
                templateApplied: Boolean(selectedTemplateId && templatePreview && approvedTemplateId === selectedTemplateId),
              });
            }}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-700 px-6 py-3 text-sm font-black text-white shadow-lg disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download size={18}/> تحميل المستند بصيغة Word
          </button>
        </div>
        {documentRevisions.length > 0 && (
          <section className={`mt-4 rounded-xl border p-3 ${theme === 'warm-light' ? 'border-slate-300 bg-slate-50' : 'border-slate-600 bg-slate-900'}`}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-black">سجل التعديلات المعتمدة</h4>
              <span className="text-[11px] text-slate-500">{documentRevisions.length} نسخة محفوظة — آخر 30 تعديل</span>
            </div>
            <ol className="space-y-2">
              {documentRevisions.map((revision, index) => (
                <li key={revision.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-300/60 bg-white p-2 text-slate-900">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-bold">التعديل {index + 1}: {revision.command}</div>
                    <div className="text-[10px] text-slate-500">{new Date(revision.createdAt).toLocaleString('ar-EG')}</div>
                  </div>
                  <button type="button" onClick={() => restoreRevision(revision.html)} className="shrink-0 rounded-md border border-sky-600 px-3 py-1.5 text-[11px] font-bold text-sky-700">استعادة هذه النسخة</button>
                </li>
              ))}
            </ol>
          </section>
        )}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>{selectedText ? `تم تحديد ${selectedText.length} حرفاً — أمر Gemini سيطبق على التحديد فقط` : 'لا يوجد تحديد — أمر Gemini سيطبق على المستند كله'}</span>
          <span>يحفظ المحرر نسخة محلية تلقائياً على هذا الجهاز.</span>
        </div>
      </section>

      <section className={`w-full rounded-2xl border p-2 shadow-lg sm:p-4 ${shell}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-black"><Sparkles size={18} className="text-amber-500"/> مساحة عمل Gemini — بنفس عرض المستند</h3>
          <button type="button" onClick={() => referenceInputRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 px-3 py-2 text-xs font-bold"><Paperclip size={15}/> إرفاق مستند مرجعي</button>
          <button type="button" onClick={() => learnedTemplateInputRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 px-3 py-2 text-xs font-bold"><FileUp size={15}/> رفع مستند استرشادي</button>
          <input ref={learnedTemplateInputRef} type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void learnFromWordTemplate(file); event.currentTarget.value = ''; }}/>
          <input ref={referenceInputRef} type="file" accept=".docx,.txt,.md" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importReference(file); event.currentTarget.value = ''; }}/>
        </div>
        {referenceName && <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-50 p-2 text-xs text-slate-800"><span className="truncate">المرجع المرفق: {referenceName}</span><button type="button" onClick={() => {setReferenceName('');setReferenceText('');}} aria-label="إزالة المرجع"><X size={15}/></button></div>}
        <textarea value={command} onChange={(e) => setCommand(e.target.value)} rows={5} placeholder="اكتب تعليماتك إلى Gemini هنا... يمكنك طلب تعديلات متتابعة على المستند الحالي." className={`mt-3 min-h-[132px] w-full rounded-xl border p-3 text-sm leading-7 ${field}`}/>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" disabled={isApplying || !command.trim()} onClick={() => void applyGemini()} className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-5 py-3 text-sm font-black text-white disabled:opacity-50">{isApplying ? <Loader2 size={17} className="animate-spin"/> : <Sparkles size={17}/>} تنفيذ وتطبيق التعديل</button>
          {isApplying && <span className="text-xs text-slate-500">جارٍ الاتصال بمهمة Gemini المحفوظة؛ لا تغلق الصفحة قبل ظهور النتيجة.</span>}
        </div>
        {isApplying && <div className={`mt-3 rounded-lg border p-3 text-sm ${theme === 'warm-light' ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-amber-700 bg-amber-950 text-amber-100'}`} role="status">{geminiResult ? 'Gemini يكتب النتيجة — يتم حفظها هنا للمراجعة...' : 'تم إرسال الطلب إلى Gemini، وجارٍ انتظار النتيجة من المهمة الخلفية...'}</div>}
        {geminiResult && <div className={`mt-4 rounded-xl border p-4 ${theme === 'warm-light' ? 'border-emerald-300 bg-emerald-50 text-slate-900' : 'border-emerald-700 bg-slate-900 text-slate-100'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-black">نتيجة Gemini — معاينة قبل الاعتماد</h4><span className="text-xs opacity-70">{geminiResult.length.toLocaleString('ar-EG')} حرف</span></div>
          <div className="mt-3 min-h-[65vh] overflow-auto rounded-lg border border-slate-300 bg-[#f1f3f5] p-1 sm:p-2" style={{ maxHeight: "85vh", colorScheme: "light", touchAction: "pan-x pan-y" }}><div style={{ width: `${794 * fitPaperZoom}px`, minHeight: `${1123 * fitPaperZoom}px`, margin: "0 auto" }}><div id="amin-gemini-paper-content" dir="rtl" lang="ar" className="min-h-[1123px] w-[794px] border border-slate-400 bg-white p-[2.5cm] text-right text-[#000000] [&_*]:!text-[#000000] shadow-2xl [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-slate-500 [&_td]:p-2 [&_th]:border [&_th]:border-slate-500 [&_th]:bg-slate-100 [&_th]:p-2 [&_p]:my-2 [&_hr]:my-4 [&_hr]:border-slate-400" style={{ transform: `scale(${fitPaperZoom})`, transformOrigin: "top left", fontFamily, fontSize, color: "#000000", backgroundColor: "#ffffff", colorScheme: "light", whiteSpace: "pre-wrap" }} dangerouslySetInnerHTML={{ __html: sanitizeDocumentHtml(geminiResult) }} /></div></div>
          {!isApplying && <div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={acceptGeminiResult} className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-800">اعتماد وإدراج النتيجة</button><button type="button" onClick={() => { setGeminiResult(''); setNotice('تم رفض النتيجة؛ المستند الأصلي لم يتغير.'); }} className={`rounded-lg border px-4 py-2.5 text-sm font-bold ${theme === 'warm-light' ? 'border-rose-300 bg-white text-rose-800 hover:bg-rose-50' : 'border-rose-700 bg-slate-950 text-rose-300 hover:bg-rose-950'}`}>رفض النتيجة</button></div>}
        </div>}
        {notice && <p role="status" className={`mt-3 rounded-lg border p-3 text-xs leading-6 ${theme === 'warm-light' ? 'border-slate-300 bg-slate-100 text-slate-800' : 'border-slate-600 bg-slate-800 text-slate-100'}`}>{notice}</p>}
      </section>
    </div>
  );
};

const FileTextIcon = () => <FilePlus2 size={20} className="text-amber-500"/>;
