import React, { useEffect, useRef, useState } from 'react';
import * as mammoth from 'mammoth';
import JSZip from 'jszip';
import { Bold, Italic, AlignRight, AlignCenter, AlignJustify, List, ListOrdered, FileUp, FilePlus2, Download, Sparkles, Paperclip, X, Loader2, Heading2, Undo2, Redo2, ArrowRight } from 'lucide-react';
import { editLegalDocumentWithGemini } from '../services/aiService.ts';
import { exportRichLegalDocToWord } from '../utils/exportHelper.ts';
import { getLegalDocTemplates, getLegalDocTemplate, type LegalDocTemplate } from '../utils/legalTemplateService.ts';

interface SmartDocumentEditorProps {
  userId: string;
  theme: 'warm-light' | 'dark';
  initialDocument: { content: string; title: string; revision: number };
  onOpenDrafting?: () => void;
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
  const allowedTags = new Set(['P','DIV','SPAN','BR','STRONG','B','EM','I','U','S','H1','H2','H3','H4','UL','OL','LI','TABLE','THEAD','TBODY','TR','TH','TD','BLOCKQUOTE','HR']);
  const allowedStyles = new Set(['text-align','direction','font-family','font-size','font-weight','font-style','text-decoration','border','border-top','border-bottom','border-left','border-right','padding','margin','background-color','width','height','vertical-align']);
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
    return htmlDoc.body.innerHTML;
  } catch { return html; }
};

export const SmartDocumentEditor: React.FC<SmartDocumentEditorProps> = ({ userId, theme, initialDocument, onOpenDrafting }) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const referenceInputRef = useRef<HTMLInputElement>(null);
  const savedRangeRef = useRef<Range | null>(null);
  const storageKey = `amin_smart_document_editor_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  const [title, setTitle] = useState('مستند قانوني جديد');
  const [command, setCommand] = useState('');
  const [referenceText, setReferenceText] = useState('');
  const [referenceName, setReferenceName] = useState('');
  const [referenceFileBlob, setReferenceFileBlob] = useState<Blob | null>(null);
  const [referenceTemplates, setReferenceTemplates] = useState<LegalDocTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [activeTemplateBlob, setActiveTemplateBlob] = useState<Blob | null>(null);
  const [activeTemplateName, setActiveTemplateName] = useState('');
  const [selectedText, setSelectedText] = useState('');
  const [isApplying, setIsApplying] = useState(false);
  const [geminiResult, setGeminiResult] = useState('');
  const [pendingWasSelection, setPendingWasSelection] = useState(false);
  const [notice, setNotice] = useState('');
  const [fontFamily, setFontFamily] = useState('Traditional Arabic');
  const [fontSize, setFontSize] = useState('18px');

  const persistHtml = () => {
    const html = editorRef.current?.innerHTML || '';
    try { localStorage.setItem(storageKey, html); } catch {}
    return html;
  };

  useEffect(() => {
    let cancelled = false;
    void getLegalDocTemplates(userId).then((templates) => { if (!cancelled) setReferenceTemplates(templates); }).catch((error) => console.warn('Word template list unavailable:', error));
    return () => { cancelled = true; };
  }, [userId]);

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

  const captureSelection = () => {
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount || !editorRef.current?.contains(selection.anchorNode)) {
      setSelectedText('');
      savedRangeRef.current = null;
      return;
    }
    const range = selection.getRangeAt(0).cloneRange();
    const text = selection.toString();
    savedRangeRef.current = text.trim() ? range : null;
    setSelectedText(text.trim());
  };

  const importWord = async (file: File) => {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const result = await mammoth.convertToHtml({ arrayBuffer });
      if (!editorRef.current) return;
      editorRef.current.innerHTML = result.value || '<p><br></p>';
      setTitle(file.name.replace(/\.docx$/i, ''));
      setActiveTemplateBlob(file.slice(0, file.size, file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'));
      setActiveTemplateName(file.name);
      persistHtml();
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
      if (/\.docx$/i.test(file.name)) {
        setReferenceFileBlob(file.slice(0, file.size, file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'));
        setActiveTemplateBlob(file.slice(0, file.size, file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'));
        setActiveTemplateName(file.name);
        setSelectedTemplateId('');
      }
      setNotice('تم إرفاق النموذج المرجعي بنصه وبنيته وتنسيقه المتاحين للتحليل.');
    } catch (error: any) {
      setNotice(error?.message || 'تعذر قراءة المستند المرجعي.');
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

  const applyGemini = async () => {
    const editor = editorRef.current;
    const currentText = htmlToText(editor?.innerHTML || '');
    if (!currentText && !referenceText) {
      setNotice('اكتب مستنداً أو أرفق مستنداً مرجعياً أولاً.');
      return;
    }
    if (!command.trim()) {
      setNotice('اكتب أمر Gemini المطلوب تنفيذه.');
      return;
    }
    const targetText = selectedText.trim() || savedRangeRef.current?.toString().trim() || '';
    setPendingWasSelection(Boolean(targetText));
    setGeminiResult('');
    setIsApplying(true);
    setNotice('جارٍ تنفيذ الأمر بواسطة Gemini...');
    try {
      const result = await editLegalDocumentWithGemini({
        documentText: currentText,
        command,
        selectedText: targetText,
        referenceText,
        userId,
      }, (chunk) => setGeminiResult((previous) => previous + chunk));
      if (!result.trim()) throw new Error('لم يصل تعديل صالح من Gemini.');
      setGeminiResult(result.trim());
      setNotice('اكتملت نتيجة Gemini. راجعها أدناه ثم اختر اعتماد التعديل أو رفضه؛ المستند الأصلي لم يتغير بعد.');
    } catch (error: any) {
      setNotice(error?.message || 'تعذر تنفيذ أمر Gemini.');
    } finally {
      setIsApplying(false);
    }
  };

  const newDocument = () => {
    if (editorRef.current) editorRef.current.innerHTML = '<p><br></p>';
    setTitle('مستند قانوني جديد');
    setReferenceName('');
    setReferenceText('');
    setReferenceFileBlob(null);
    setActiveTemplateBlob(null);
    setActiveTemplateName('');
    setSelectedTemplateId('');
    setGeminiResult('');
    setSelectedText('');
    savedRangeRef.current = null;
    setNotice('تم فتح مستند فارغ.');
    persistHtml();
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
      setGeminiResult('');
      setCommand('');
      setNotice(pendingWasSelection ? 'تم اعتماد تعديل Gemini على الجزء المحدد.' : 'تم اعتماد نتيجة Gemini في المستند.');
    }
  };

  const shell = theme === 'warm-light'
    ? 'bg-white text-slate-900 border-slate-200'
    : 'bg-[#0f172a] text-slate-100 border-slate-700';
  const field = theme === 'warm-light'
    ? 'bg-white border-slate-300 text-slate-900 placeholder:text-slate-400'
    : 'bg-slate-950 border-slate-700 text-slate-100 placeholder:text-slate-500';

  return (
    <div className="mx-auto max-w-7xl space-y-4 px-3 py-4 sm:px-6" dir="rtl">
      <section className={`rounded-2xl border p-4 shadow-lg ${shell}`}>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-black sm:text-xl"><FileTextIcon /> محرر المستندات الذكي <span className="rounded-md bg-amber-100 px-2 py-1 text-[10px] font-bold text-amber-900">Word + Gemini</span></h2>
            <p className="mt-1 text-xs text-slate-500">حرّر يدوياً، أو حدّد جزءاً واطلب تعديله، أو أرفق نموذجاً مرجعياً.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={newDocument} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold"><FilePlus2 size={15}/> مستند جديد</button>
            <button type="button" onClick={() => fileInputRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-700 px-3 py-2 text-xs font-bold text-white"><FileUp size={15}/> استيراد Word</button>
            <button type="button" onClick={() => void exportRichLegalDocToWord(editorRef.current?.innerHTML || '', title, activeTemplateBlob || undefined)} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white"><Download size={15}/> تصدير Word A4</button>
            {onOpenDrafting && <button type="button" onClick={onOpenDrafting} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 px-3 py-2 text-xs font-bold"><ArrowRight size={15}/> الصياغة القانونية</button>}
          </div>
        </div>
        <input ref={fileInputRef} type="file" accept=".docx" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importWord(file); event.currentTarget.value = ''; }}/>
        <div className={`mt-4 flex flex-wrap items-center gap-2 rounded-xl border p-2 ${theme === 'warm-light' ? 'border-slate-300 bg-slate-100' : 'border-slate-600 bg-slate-800'}`}>
          <button type="button" title="عريض" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('bold')} className={`rounded-md border p-2 ${theme === 'warm-light' ? 'border-slate-300 bg-white text-slate-900 hover:bg-slate-200' : 'border-slate-500 bg-slate-900 text-slate-100 hover:bg-slate-700'}`}><Bold size={16}/></button>
          <button type="button" title="مائل" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('italic')} className="rounded-md border bg-white p-2 text-slate-800"><Italic size={16}/></button>
          <button type="button" title="عنوان" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('formatBlock', 'h2')} className="rounded-md border bg-white p-2 text-slate-800"><Heading2 size={16}/></button>
          <button type="button" title="محاذاة لليمين" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyRight')} className="rounded-md border bg-white p-2 text-slate-800"><AlignRight size={16}/></button>
          <button type="button" title="توسيط" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyCenter')} className="rounded-md border bg-white p-2 text-slate-800"><AlignCenter size={16}/></button>
          <button type="button" title="ضبط" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyFull')} className="rounded-md border bg-white p-2 text-slate-800"><AlignJustify size={16}/></button>
          <button type="button" title="قائمة نقطية" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertUnorderedList')} className="rounded-md border bg-white p-2 text-slate-800"><List size={16}/></button>
          <button type="button" title="قائمة مرقمة" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertOrderedList')} className="rounded-md border bg-white p-2 text-slate-800"><ListOrdered size={16}/></button>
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
        <div className="mt-3">
          <input value={title} onChange={(e) => setTitle(e.target.value)} className={`w-full rounded-lg border px-3 py-2 text-sm font-bold ${field}`} placeholder="عنوان المستند"/>
        </div>
        <div
          ref={editorRef}
          contentEditable={!isApplying}
          suppressContentEditableWarning
          dir="rtl"
          lang="ar"
          onInput={persistHtml}
          onMouseUp={captureSelection}
          onKeyUp={captureSelection}
          className={`mt-3 mx-auto min-h-[calc(100vw*1.414)] w-full max-w-[794px] rounded-sm border p-4 sm:min-h-[1123px] sm:p-[2.5cm] text-right leading-[2] shadow-xl outline-none focus:border-amber-500 ${theme === 'warm-light' ? 'border-slate-300 bg-white text-slate-950' : 'border-slate-500 bg-white text-slate-950'}`}
          style={{ width: '210mm', maxWidth: '100%', minHeight: 'min(297mm, calc(100vw * 1.414))', aspectRatio: '210 / 297', boxSizing: 'border-box', fontFamily, fontSize, direction: 'rtl', unicodeBidi: 'plaintext', textAlign: 'right', whiteSpace: 'pre-wrap' }}
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>{selectedText ? `تم تحديد ${selectedText.length} حرفاً — أمر Gemini سيطبق على التحديد فقط` : 'لا يوجد تحديد — أمر Gemini سيطبق على المستند كله'}</span>
          <span>يحفظ المحرر نسخة محلية تلقائياً على هذا الجهاز.</span>
        </div>
      </section>

      <section className={`rounded-2xl border p-4 shadow-lg ${shell}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-black"><Sparkles size={18} className="text-amber-500"/> أوامر Gemini داخل المستند</h3>
          <button type="button" onClick={() => referenceInputRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 px-3 py-2 text-xs font-bold"><Paperclip size={15}/> إرفاق مستند مرجعي</button>
          <input ref={referenceInputRef} type="file" accept=".docx,.txt,.md" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importReference(file); event.currentTarget.value = ''; }}/>
        </div>
        <div className={`mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 ${field.includes('bg-white') ? 'text-slate-900' : 'text-slate-100'}`}>
          <label className="text-xs font-bold">قالب Word من خزنة المكتبة القانونية
            <select value={selectedTemplateId} onChange={(e) => { const id = e.target.value; setSelectedTemplateId(id); if (!id) { if (!referenceFileBlob) { setActiveTemplateBlob(null); setActiveTemplateName(''); } return; } void getLegalDocTemplate(id, userId).then((template) => { if (template) { setActiveTemplateBlob(template.blob); setActiveTemplateName(template.fileName); setNotice('تم اختيار قالب الخزنة؛ سيُستخدم ملف Word الأصلي عند التصدير.'); } else setNotice('تعذر تحميل القالب المختار من الخزنة.'); }).catch(() => setNotice('تعذر قراءة ملف القالب من الخزنة.')); }} className={`mt-1 w-full rounded-lg border p-2 ${field}`}>
              <option value="">بدون قالب من الخزنة</option>
              {referenceTemplates.map((template) => <option key={template.id} value={template.id}>{template.title} — {template.workType}</option>)}
            </select>
          </label>
          <div className="flex items-end text-xs opacity-80">يمكنك اختيار قالب الخزنة أو إرفاق ملف DOCX خاص بهذا الطلب. الملف المرفق يصبح قالب التصدير النشط.</div>
        </div>
        {referenceName && <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-50 p-2 text-xs text-slate-800"><span className="truncate">المرجع المرفق: {referenceName}</span><button type="button" onClick={() => {setReferenceName('');setReferenceText('');setReferenceFileBlob(null); if (selectedTemplateId) { void getLegalDocTemplate(selectedTemplateId, userId).then((t) => { if(t){setActiveTemplateBlob(t.blob);setActiveTemplateName(t.fileName);} }); } else {setActiveTemplateBlob(null);setActiveTemplateName('');} }} aria-label="إزالة المرجع"><X size={15}/></button></div>}
        <textarea value={command} onChange={(e) => setCommand(e.target.value)} rows={3} placeholder="مثال: أعد صياغة الفقرة المحددة بأسلوب قضائي أقوى، مع الحفاظ على معناها..." className={`mt-3 w-full rounded-xl border p-3 text-sm leading-7 ${field}`}/>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" disabled={isApplying || !command.trim()} onClick={() => void applyGemini()} className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-5 py-3 text-sm font-black text-white disabled:opacity-50">{isApplying ? <Loader2 size={17} className="animate-spin"/> : <Sparkles size={17}/>} تنفيذ وتطبيق التعديل</button>
          {isApplying && <span className="text-xs text-slate-500">جارٍ الاتصال بمهمة Gemini المحفوظة؛ لا تغلق الصفحة قبل ظهور النتيجة.</span>}
        </div>
        {isApplying && <div className={`mt-3 rounded-lg border p-3 text-sm ${theme === 'warm-light' ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-amber-700 bg-amber-950 text-amber-100'}`} role="status">{geminiResult ? 'Gemini يكتب النتيجة — يتم حفظها هنا للمراجعة...' : 'تم إرسال الطلب إلى Gemini، وجارٍ انتظار النتيجة من المهمة الخلفية...'}</div>}
        {geminiResult && <div className={`mt-4 rounded-xl border p-4 ${theme === 'warm-light' ? 'border-emerald-300 bg-emerald-50 text-slate-900' : 'border-emerald-700 bg-slate-900 text-slate-100'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-black">نتيجة Gemini — معاينة قبل الاعتماد</h4><span className="text-xs opacity-70">{geminiResult.length.toLocaleString('ar-EG')} حرف</span></div>
          <div dir="rtl" className="mt-3 max-h-[620px] overflow-auto rounded-lg border border-current/20 bg-white p-4 text-right text-slate-950 [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-slate-500 [&_td]:p-2 [&_th]:border [&_th]:border-slate-500 [&_th]:bg-slate-100 [&_th]:p-2 [&_p]:my-2 [&_hr]:my-4 [&_hr]:border-slate-400" dangerouslySetInnerHTML={{ __html: sanitizeDocumentHtml(geminiResult) }} />
          {!isApplying && <div className="mt-3 flex flex-wrap gap-2"><button type="button" onClick={acceptGeminiResult} className="rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-emerald-800">اعتماد وإدراج النتيجة</button><button type="button" onClick={() => { setGeminiResult(''); setNotice('تم رفض النتيجة؛ المستند الأصلي لم يتغير.'); }} className={`rounded-lg border px-4 py-2.5 text-sm font-bold ${theme === 'warm-light' ? 'border-rose-300 bg-white text-rose-800 hover:bg-rose-50' : 'border-rose-700 bg-slate-950 text-rose-300 hover:bg-rose-950'}`}>رفض النتيجة</button></div>}
        </div>}
        {notice && <p role="status" className={`mt-3 rounded-lg border p-3 text-xs leading-6 ${theme === 'warm-light' ? 'border-slate-300 bg-slate-100 text-slate-800' : 'border-slate-600 bg-slate-800 text-slate-100'}`}>{notice}</p>}
      </section>
    </div>
  );
};

const FileTextIcon = () => <FilePlus2 size={20} className="text-amber-500"/>;
