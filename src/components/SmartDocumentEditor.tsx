import React, { useEffect, useRef, useState } from 'react';
import * as mammoth from 'mammoth';
import { Bold, Italic, AlignRight, AlignCenter, AlignJustify, List, ListOrdered, FileUp, FilePlus2, Download, Sparkles, Paperclip, X, Loader2, Heading2, Undo2, Redo2, ArrowRight } from 'lucide-react';
import { editLegalDocumentWithGemini } from '../services/aiService.ts';
import { exportRichLegalDocToWord } from '../utils/exportHelper.ts';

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
  const [selectedText, setSelectedText] = useState('');
  const [isApplying, setIsApplying] = useState(false);
  const [notice, setNotice] = useState('');
  const [fontFamily, setFontFamily] = useState('Traditional Arabic');
  const [fontSize, setFontSize] = useState('18px');

  const persistHtml = () => {
    const html = editorRef.current?.innerHTML || '';
    try { localStorage.setItem(storageKey, html); } catch {}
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
        const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
        text = result.value;
      } else if (/\.(txt|md)$/i.test(file.name)) {
        text = await file.text();
      } else {
        throw new Error('المستند المرجعي المدعوم حالياً: DOCX أو TXT أو MD.');
      }
      setReferenceText(text.slice(0, 120000));
      setReferenceName(file.name);
      setNotice('تم إرفاق المستند المرجعي وإتاحته لأوامر Gemini.');
    } catch (error: any) {
      setNotice(error?.message || 'تعذر قراءة المستند المرجعي.');
    }
  };

  const replaceSelection = (replacement: string, wasSelection: boolean): boolean => {
    const editor = editorRef.current;
    const range = savedRangeRef.current;
    if (editor && range && editor.contains(range.commonAncestorContainer)) {
      range.deleteContents();
      const fragment = document.createDocumentFragment();
      const lines = replacement.replace(/\r\n?/g, '\n').split('\n');
      lines.forEach((line, index) => {
        if (index) fragment.appendChild(document.createElement('br'));
        fragment.appendChild(document.createTextNode(line));
      });
      range.insertNode(fragment);
      savedRangeRef.current = null;
    } else if (editor && !wasSelection) {
      editor.innerHTML = textToHtml(replacement);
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
    setIsApplying(true);
    setNotice('جارٍ تنفيذ الأمر بواسطة Gemini...');
    try {
      const result = await editLegalDocumentWithGemini({
        documentText: currentText,
        command,
        selectedText: targetText,
        referenceText,
        userId,
      });
      if (!result.trim()) throw new Error('لم يصل تعديل صالح من Gemini.');
      const applied = replaceSelection(result.trim(), Boolean(targetText));
      if (applied) {
        setCommand('');
        setNotice(targetText ? 'تم تطبيق تعديل Gemini على الجزء المحدد.' : 'تم تحديث المستند وفق أمر Gemini.');
      }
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
    setNotice('تم فتح مستند فارغ.');
    persistHtml();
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
            <button type="button" onClick={() => void exportRichLegalDocToWord(editorRef.current?.innerHTML || '', title)} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white"><Download size={15}/> تصدير DOCX</button>
            {onOpenDrafting && <button type="button" onClick={onOpenDrafting} className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 px-3 py-2 text-xs font-bold"><ArrowRight size={15}/> الصياغة القانونية</button>}
          </div>
        </div>
        <input ref={fileInputRef} type="file" accept=".docx" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importWord(file); event.currentTarget.value = ''; }}/>
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2">
          <button type="button" title="عريض" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('bold')} className="rounded-md border bg-white p-2 text-slate-800"><Bold size={16}/></button>
          <button type="button" title="مائل" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('italic')} className="rounded-md border bg-white p-2 text-slate-800"><Italic size={16}/></button>
          <button type="button" title="عنوان" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('formatBlock', 'h2')} className="rounded-md border bg-white p-2 text-slate-800"><Heading2 size={16}/></button>
          <button type="button" title="محاذاة لليمين" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyRight')} className="rounded-md border bg-white p-2 text-slate-800"><AlignRight size={16}/></button>
          <button type="button" title="توسيط" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyCenter')} className="rounded-md border bg-white p-2 text-slate-800"><AlignCenter size={16}/></button>
          <button type="button" title="ضبط" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('justifyFull')} className="rounded-md border bg-white p-2 text-slate-800"><AlignJustify size={16}/></button>
          <button type="button" title="قائمة نقطية" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertUnorderedList')} className="rounded-md border bg-white p-2 text-slate-800"><List size={16}/></button>
          <button type="button" title="قائمة مرقمة" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertOrderedList')} className="rounded-md border bg-white p-2 text-slate-800"><ListOrdered size={16}/></button>
          <select aria-label="نوع الخط" value={fontFamily} onChange={(e) => { setFontFamily(e.target.value); if (savedRangeRef.current) runFormat('fontName', e.target.value); else if (editorRef.current) { editorRef.current.style.fontFamily = e.target.value; persistHtml(); } }} className="rounded-md border bg-white px-2 py-2 text-xs text-slate-900"><option>Traditional Arabic</option><option>Arial</option><option>Amiri</option><option>Cairo</option></select>
          <select aria-label="حجم الخط" value={fontSize} onChange={(e) => { setFontSize(e.target.value); const sizeMap: Record<string, string> = { '16px': '3', '18px': '4', '20px': '5', '22px': '6', '24px': '7' }; if (savedRangeRef.current) runFormat('fontSize', sizeMap[e.target.value] || '4'); else if (editorRef.current) { editorRef.current.style.fontSize = e.target.value; persistHtml(); } }} className="rounded-md border bg-white px-2 py-2 text-xs text-slate-900"><option value="16px">16</option><option value="18px">18</option><option value="20px">20</option><option value="22px">22</option><option value="24px">24</option></select>
          <button type="button" title="تراجع" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('undo')} className="rounded-md border bg-white p-2 text-slate-800"><Undo2 size={16}/></button>
          <button type="button" title="إعادة" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('redo')} className="rounded-md border bg-white p-2 text-slate-800"><Redo2 size={16}/></button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertText', 'الديباجة: ')} className="rounded-md border bg-white px-2 py-2 text-xs text-slate-800">إدراج الديباجة</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => runFormat('insertText', '\nالطلبات الختامية: ')} className="rounded-md border bg-white px-2 py-2 text-xs text-slate-800">الطلبات الختامية</button>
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
          className={`mt-3 min-h-[55vh] rounded-xl border p-5 text-right leading-[2] shadow-inner outline-none focus:border-amber-500 sm:min-h-[680px] ${theme === 'warm-light' ? 'border-slate-300 bg-white text-slate-950' : 'border-slate-600 bg-slate-50 text-slate-950'}`}
          style={{ fontFamily, fontSize, direction: 'rtl', unicodeBidi: 'plaintext', textAlign: 'right', whiteSpace: 'pre-wrap' }}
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
        {referenceName && <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-50 p-2 text-xs text-slate-800"><span className="truncate">المرجع المرفق: {referenceName}</span><button type="button" onClick={() => {setReferenceName('');setReferenceText('');}} aria-label="إزالة المرجع"><X size={15}/></button></div>}
        <textarea value={command} onChange={(e) => setCommand(e.target.value)} rows={3} placeholder="مثال: أعد صياغة الفقرة المحددة بأسلوب قضائي أقوى، مع الحفاظ على معناها..." className={`mt-3 w-full rounded-xl border p-3 text-sm leading-7 ${field}`}/>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" disabled={isApplying || !command.trim()} onClick={() => void applyGemini()} className="inline-flex items-center gap-2 rounded-xl bg-amber-600 px-5 py-3 text-sm font-black text-white disabled:opacity-50">{isApplying ? <Loader2 size={17} className="animate-spin"/> : <Sparkles size={17}/>} تنفيذ وتطبيق التعديل</button>
          {isApplying && <span className="text-xs text-slate-500">جارٍ الاتصال بمهمة Gemini المحفوظة؛ لا تغلق الصفحة قبل ظهور النتيجة.</span>}
        </div>
        {notice && <p role="status" className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs leading-6 text-slate-700">{notice}</p>}
      </section>
    </div>
  );
};

const FileTextIcon = () => <FilePlus2 size={20} className="text-amber-500"/>;
