import React, { useEffect, useRef, useState } from 'react';
import { getSessionToken } from '../services/authService.ts';
import { persistentStorage } from '../utils/persistentStorage.ts';
import { VoiceDictateButton } from './VoiceDictateButton.tsx';

interface ChatMessage { role: 'user' | 'assistant'; content: string }
interface Props { taskType: 'deconstruct' | 'qualify' | 'draft'; userId?: string | null; caseId?: string; originalContext: string; result: string; onResultChange?: (nextResult: string) => void }

export const LegalFollowupChat: React.FC<Props> = ({ taskType, userId, caseId, originalContext, result, onResultChange }) => {
  // A context-specific key preserves a conversation on refresh but isolates different cases.
  const contextIdentity = `${String(caseId || '')}\n${originalContext}`;
  const contextFingerprint = (() => {
    let hash = 2166136261;
    for (let i = 0; i < contextIdentity.length; i += 1) {
      hash ^= contextIdentity.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36);
  })();
  const storageKey = `amin_legal_followup_${taskType}_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}_${contextFingerprint}`;
  const [messages, setMessages] = useState<ChatMessage[]>(() => {
    const parsed = persistentStorage.getJSON<any[]>(storageKey, []);
    return Array.isArray(parsed) ? parsed.filter((message: any) =>
      message && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string'
    ) : [];
  });
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copiedMessage, setCopiedMessage] = useState<string | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const requestSequenceRef = useRef(0);
  const activeRequestRef = useRef<{ requestId: number; question: string; storageKey: string } | null>(null);
  const currentPropsRef = useRef({ storageKey, originalContext, result });
  currentPropsRef.current = { storageKey, originalContext, result };
  const previousStorageKeyRef = useRef(storageKey);
  const previousResultRef = useRef(result);
  const persistedStorageKeyRef = useRef(storageKey);

  // Invalidate responses when the case context or current result changes, and
  // load the transcript belonging to the newly selected context.
  useEffect(() => {
    const contextChanged = previousStorageKeyRef.current !== storageKey;
    const resultChanged = previousResultRef.current !== result;
    if (!contextChanged && !resultChanged) return;

    const interruptedRequest = activeRequestRef.current;
    requestSequenceRef.current += 1;
    setLoading(false);
    setError('');
    previousResultRef.current = result;

    if (interruptedRequest && interruptedRequest.requestId < requestSequenceRef.current) {
      activeRequestRef.current = null;
      if (!contextChanged && resultChanged) {
        setMessages((current) => {
          const last = current[current.length - 1];
          return last?.role === 'user' && last.content === interruptedRequest.question
            ? current.slice(0, -1)
            : current;
        });
        setDraft(interruptedRequest.question);
        setError('تغيّرت النتيجة أثناء إعداد الرد. أعد إرسال السؤال بعد استقرار النتيجة.');
      }
    }

    if (contextChanged) {
      previousStorageKeyRef.current = storageKey;
      let savedMessages: ChatMessage[] = [];
      const parsed = persistentStorage.getJSON<any[]>(storageKey, []);
      if (Array.isArray(parsed)) {
        savedMessages = parsed.filter((message: any) =>
          message && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string'
        );
      }
      setMessages(savedMessages);
      setDraft('');
    }
  }, [storageKey, result]);

  useEffect(() => {
    let active = true;
    void persistentStorage.getItemAsync(storageKey, '').then((saved) => {
      if (!active || !saved) return;
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter((message: any) =>
            message && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string'
          );
          setMessages((current) => current.length ? current : valid);
        }
      } catch {}
    });
    return () => { active = false; };
  }, [storageKey]);

  // Keep the newest message visible when opening the chat, sending a message,
  // receiving a reply, or showing/hiding the loading indicator.
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages, loading]);

  const copyMessage = async (content: string, messageKey: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
      } else {
        const textArea = document.createElement('textarea');
        textArea.value = content;
        textArea.setAttribute('readonly', '');
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(textArea);
        if (!copied) throw new Error('copy_failed');
      }
      setError('');
      setCopiedMessage(messageKey);
      window.setTimeout(() => {
        setCopiedMessage((current) => current === messageKey ? null : current);
      }, 1600);
    } catch {
      setError('تعذر نسخ الرسالة تلقائياً. حاول مرة أخرى أو حدّد النص وانسخه يدوياً.');
    }
  };

  useEffect(() => {
    // Do not briefly write the previous context's transcript under a new key.
    if (persistedStorageKeyRef.current !== storageKey) {
      persistedStorageKeyRef.current = storageKey;
      return;
    }
    if (messages.length) persistentStorage.setJSON(storageKey, messages);
  }, [messages, storageKey]);

  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    const question = draft.trim();
    if (!question || loading || !result.trim()) return;
    const savedTurns = messages.filter((message) =>
      message && (message.role === 'user' || message.role === 'assistant') && typeof message.content === 'string'
    );
    const lastSavedTurn = savedTurns[savedTurns.length - 1];
    const turnsBeforeQuestion = lastSavedTurn?.role === 'user' && lastSavedTurn.content === question
      ? savedTurns.slice(0, -1)
      : savedTurns;
    const outboundMessages: ChatMessage[] = [
      ...turnsBeforeQuestion.slice(-8),
      { role: 'user', content: question },
    ];
    const sessionToken = getSessionToken();
    if (!sessionToken) {
      setError('تعذر العثور على رمز جلسة الحساب في هذا المتصفح. حدّث الصفحة، وإذا استمرت المشكلة سجّل الدخول مرة أخرى.');
      return;
    }
    const requestId = ++requestSequenceRef.current;
    activeRequestRef.current = { requestId, question, storageKey };
    const requestStorageKey = storageKey;
    const requestOriginalContext = originalContext;
    const requestResult = result;
    const isRequestCurrent = () =>
      requestId === requestSequenceRef.current &&
      currentPropsRef.current.storageKey === requestStorageKey &&
      currentPropsRef.current.originalContext === requestOriginalContext &&
      currentPropsRef.current.result === requestResult;

    if (lastSavedTurn?.role === 'user' && lastSavedTurn.content === question) {
      // A refresh may interrupt a local request after its question was saved.
      // Retrying that same question must not duplicate it in the transcript.
      setMessages((current) => {
        const last = current[current.length - 1];
        return last?.role === 'user' && last.content === question
          ? current
          : [...current, { role: 'user', content: question }];
      });
    } else {
      setMessages([...messages, { role: 'user', content: question }]);
    }
    setDraft('');
    setLoading(true);
    setError('');
    try {
      const headers = {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + sessionToken,
      };
      const response = await fetch('/api/gemini/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          taskType,
          originalContext: requestOriginalContext,
          result: requestResult,
          messages: outboundMessages,
        }),
      });
      const finalData = await response.json().catch(() => ({}));
      if (!response.ok) {
        const failure: any = new Error(finalData?.error || ('تعذر تنفيذ رد الدردشة (' + response.status + ').'));
        failure.statusCode = response.status;
        throw failure;
      }
      if (!isRequestCurrent()) return;
      const answer = String(finalData?.result || '').replace(/^\s*(?:reply|response|answer)\s*[:：-]?\s*(?:\r?\n)?/i, '').trim();
      if (!answer) throw new Error('لم تصل إجابة صالحة. احتفظ بسؤالك وأعد المحاولة بعد قليل.');
      const updatedResult = typeof finalData?.updatedResult === 'string' ? finalData.updatedResult.replace(/^\s*(?:reply|response|answer)\s*[:：-]?\s*(?:\r?\n)?/i, '').trim() : '';
      if (!isRequestCurrent()) return;
      if (updatedResult && updatedResult !== requestResult.trim()) onResultChange?.(updatedResult);
      setMessages((current) => [...current, { role: 'assistant', content: answer }]);
    } catch (err: any) {
      if (!isRequestCurrent()) return;
      setMessages((current) => {
        const last = current[current.length - 1];
        return last?.role === 'user' && last.content === question ? current.slice(0, -1) : current;
      });
      setDraft(question);
      setError(err?.message || 'تعذر الاتصال بالمساعد القانوني. تحقق من الاتصال ثم أعد المحاولة.');
    } finally {
      if (activeRequestRef.current?.requestId === requestId) activeRequestRef.current = null;
      if (requestId === requestSequenceRef.current) setLoading(false);
    }
  };

  if (!result.trim()) return null;
  return <section className="mt-5 rounded-2xl border border-emerald-700/60 bg-slate-950/70 p-4 space-y-3" dir="rtl">
    <div><h3 className="font-bold text-emerald-300">مناقشة النتيجة مع أمين</h3><p className="text-xs text-slate-400 mt-1">اسأل عن أي نقطة أو اطلب تعديل النتيجة نفسها؛ عند طلب التعديل سيحدّث أمين النتيجة المعروضة والمحفوظة لتصبح هي النسخة المستخدمة في التصدير.</p></div>
    {messages.length > 0 && <div ref={messagesContainerRef} className="space-y-3 max-h-96 overflow-y-auto" aria-live="polite">
      {messages.map((message, index) => {
        const messageKey = `${index}-${message.role}`;
        return <div key={messageKey} className={`rounded-xl p-3 whitespace-pre-wrap text-sm leading-7 ${message.role === 'user' ? 'bg-slate-800 text-white' : 'bg-emerald-950/60 border border-emerald-900 text-slate-100'}`}>
          <div className="mb-1 flex items-center justify-between gap-2">
            <div className="text-[10px] font-bold text-emerald-300">{message.role === 'user' ? 'سؤالك' : 'إجابة أمين'}</div>
            <button type="button" onClick={() => void copyMessage(message.content, messageKey)} className="shrink-0 rounded-md border border-slate-600/70 bg-slate-900/70 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:bg-slate-700 focus:outline-none focus:ring-1 focus:ring-emerald-400" aria-label={`نسخ ${message.role === 'user' ? 'سؤالك' : 'إجابة أمين'}`} title="نسخ الرسالة">
              {copiedMessage === messageKey ? '✓ تم النسخ' : '⧉ نسخ'}
            </button>
          </div>
          {message.content}
        </div>;
      })}
      {loading && <div className="text-xs text-emerald-300 animate-pulse">جارٍ إعداد الرد مع مراعاة سياق القضية...</div>}
    </div>}
    {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
    <form onSubmit={send} className="flex flex-col sm:flex-row gap-2">
      <div className="flex flex-col gap-2 flex-1 min-w-0">
        <div className="flex items-center justify-start">
          <VoiceDictateButton
            title="إملاء سؤال أو طلب قانوني"
            onTranscript={(text) => setDraft((current) => current ? `${current} ${text}` : text)}
          />
        </div>
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} maxLength={10000} placeholder="اسأل عن النتيجة أو اكتب التعديل المطلوب تنفيذه عليها..." className="w-full min-w-0 rounded-xl border border-slate-700 bg-slate-900 p-3 text-sm text-white outline-none focus:border-emerald-500" />
      </div>
      <button type="submit" disabled={loading || !draft.trim()} className="rounded-xl bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 px-5 py-3 text-sm font-bold text-white">{loading ? 'جارٍ الرد...' : 'إرسال السؤال'}</button>
    </form>
  </section>;
};
