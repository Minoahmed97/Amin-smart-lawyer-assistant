import React, { useState, useEffect, useRef } from 'react';
import { deconstructBrief, resumeSavedAiTask } from '../services/aiService.ts';
import { FileUploadZone } from './FileUploadZone.tsx';
import { VoiceDictateButton } from './VoiceDictateButton.tsx';
import { AppliedRulesAuditBadge } from './AppliedRulesAuditBadge.tsx';
import { persistentStorage } from '../utils/persistentStorage.ts';
import { LegalFollowupChat } from './LegalFollowupChat.tsx';
import { LegalFactsCompletenessReview } from './LegalFactsCompletenessReview.tsx';
import { LegalStatuteVerificationReport, splitStatuteVerificationReport } from './LegalStatuteVerificationReport.tsx';
import {
  ShieldAlert,
  Loader2,
  Copy,
  Check,
  Printer,
  RotateCcw,
  FileCheck,
  Crosshair,
  Table,
  FileText,
  ListOrdered,
  ZoomIn,
  ZoomOut,
  Download,
  Sparkles,
  Scale,
  ArrowRight,
  Share2,
  AlertTriangle,
  RefreshCw,
  Save,
} from 'lucide-react';
import { copyTextSafely, shareLegalDoc } from '../utils/clipboardHelper.ts';
import { exportLegalDocToWord } from '../utils/exportHelper.ts';
import { combineLegalStrategyOutput, splitLegalStrategyOutput, splitDeconstructionTransferOutput } from '../utils/legalStrategyOutput.ts';
import type { DeconstructionDraftingTransfer, LegalCaseContext, LegalCaseResult, LegalCaseMaterial } from '../types.ts';

interface DeconstructViewProps {
  userId: string;
  taskMode?: 'deconstruct' | 'reply';
  caseContext?: LegalCaseContext;
  caseSelectionRevision?: number;
  onSaveCase?: () => void;
  onSaveCaseMaterial?: (material: LegalCaseMaterial) => void;
  onSwitchTab?: (tab: 'draft' | 'deconstruct' | 'qualify' | 'defenses' | 'vault') => void;
  onTransferToDrafting?: (transfer: DeconstructionDraftingTransfer) => void;
  onSaveCaseResult?: (result: LegalCaseResult) => void;
  onClearCaseSelection?: () => void;
}

export const DeconstructView: React.FC<DeconstructViewProps> = ({
  userId,
  taskMode = 'deconstruct',
  caseContext,
  caseSelectionRevision = 0,
  onSaveCase,
  onSaveCaseMaterial,
  onSwitchTab,
  onTransferToDrafting,
  onSaveCaseResult,
  onClearCaseSelection,
}) => {
  const [opponentBriefText, setOpponentBriefText] = useState<string>(() => {
    return persistentStorage.getItem('judicial_deconstruct_brief', '');
  });
  const [courtType, setCourtType] = useState<string>(() => {
    return persistentStorage.getItem('judicial_deconstruct_court', '');
  });
  const [caseNature, setCaseNature] = useState<string>(() => {
    return persistentStorage.getItem('judicial_deconstruct_nature', '');
  });
  const [responseWorkType, setResponseWorkType] = useState<string>(() => {
    return persistentStorage.getItem('judicial_deconstruct_response_work_type', '__smart__') || '__smart__';
  });
  const [customResponseWorkType, setCustomResponseWorkType] = useState<string>(() =>
    persistentStorage.getItem('judicial_deconstruct_custom_response_work_type', ''),
  );
  const [sourceDocumentType, setSourceDocumentType] = useState<string>(() =>
    persistentStorage.getItem('judicial_deconstruct_source_document_type', ''),
  );
  const [mandatoryRequests, setMandatoryRequests] = useState<string>(() =>
    persistentStorage.getItem('judicial_deconstruct_mandatory_requests', ''),
  );
  const [ourPosition, setOurPosition] = useState<string>(() => {
    return persistentStorage.getItem('judicial_deconstruct_position', '');
  });
  const [additionalFacts, setAdditionalFacts] = useState<string>(() => {
    return persistentStorage.getItem('judicial_deconstruct_addfacts', '');
  });
  const resultStorageKey = taskMode === 'reply' ? 'judicial_reply_result' : 'judicial_deconstruct_result';
  const [analysisResult, setAnalysisResult] = useState<string>(() => {
    return persistentStorage.getItem(resultStorageKey, '');
  });
  const [uploadedDocName, setUploadedDocName] = useState<string>(() => {
    return persistentStorage.getItem('judicial_deconstruct_docname', '');
  });
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [generationStage, setGenerationStage] = useState<'drafting' | 'reviewing'>('drafting');
  const [isUploadingDoc, setIsUploadingDoc] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [activeOutputTab, setActiveOutputTab] = useState<'full' | 'counterBrief' | 'analysis' | 'table'>('full');
  const [fontFamily, setFontFamily] = useState<'traditional' | 'amiri'>('traditional');
  const [fontSizePt, setFontSizePt] = useState<number>(18);
  const [isLiveEditing, setIsLiveEditing] = useState<boolean>(false);
  const resultCaseIdRef = useRef<string | null>(null);
  const caseResultIdRef = useRef<string | null>(null);
  const resultOperationRef = useRef(0);
  const clearPersistenceRef = useRef(false);

  useEffect(() => {
    if (!caseContext?.caseId) return;
    const materials = Array.isArray(caseContext.materials) ? caseContext.materials : [];
    const latestSource = [...materials].reverse().find((item) =>
      item.kind === 'opponent_pleading' || item.kind === 'case_facts' || item.kind === 'supporting_document'
    ) || [...materials].reverse().find((item) => item.kind === 'drafting_snapshot');
    const expectedResultKind = taskMode === 'reply' ? 'reply' : 'deconstruction';
    const latestResult = [...(caseContext.results || [])].reverse().find((item) => item.kind === expectedResultKind);
    setOpponentBriefText(latestSource?.content || latestResult?.sourceText || '');
    setUploadedDocName(latestSource?.title || '');
    setAnalysisResult(latestResult?.content || '');
    resultCaseIdRef.current = null;
    caseResultIdRef.current = latestResult?.id || null;
    persistentStorage.setItem('judicial_deconstruct_brief', latestSource?.content || latestResult?.sourceText || '');
    persistentStorage.setItem('judicial_deconstruct_docname', latestSource?.title || '');
    persistentStorage.setItem(resultStorageKey, latestResult?.content || '');
  }, [caseContext?.caseId, caseSelectionRevision, taskMode]);

  const caseHistoryEntries = [
    ...(caseContext?.materials || []).map((item) => ({
      id: `material-${item.id}`,
      date: item.capturedAt,
      category: 'مستند / واقعة',
      title: item.title || item.kind,
      content: item.content,
    })),
    ...(caseContext?.results || []).map((item) => ({
      id: `result-${item.id}`,
      date: item.createdAt,
      category: 'نتيجة عمل سابقة',
      title: item.title || item.kind,
      content: item.content,
    })),
    ...(caseContext?.priorAnalysis || []).map((item, index) => ({
      id: `prior-${index}-${item.capturedAt}`,
      date: item.capturedAt,
      category: 'تحليل سابق',
      title: item.type === 'qualification' ? 'تكييف قانوني سابق' : 'تفنيد سابق',
      content: item.content,
    })),
  ].sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());

  const statuteVerification = splitStatuteVerificationReport(analysisResult);
  const deconstructOutput = splitLegalStrategyOutput(statuteVerification.document);
  const legalStrategyRecommendation = deconstructOutput.strategy;
  const transferSections = splitDeconstructionTransferOutput(deconstructOutput.document);
  const analysisReport = transferSections.report;

  useEffect(() => {
    const caseId = caseContext?.caseId;
    if (!caseId || resultCaseIdRef.current !== caseId || !analysisResult.trim()) return;
    onSaveCaseResult?.({
      id: caseResultIdRef.current || `result-${caseId}-${taskMode}`,
      kind: taskMode === 'reply' ? 'reply' : 'deconstruction',
      title: taskMode === 'reply' ? 'نتيجة الرد على المستندات' : 'نتيجة تفنيد المستندات',
      content: analysisResult,
      sourceText: [opponentBriefText, ourPosition ? '[موقفنا]:\n' + ourPosition : '', additionalFacts ? '[وقائع إضافية]:\n' + additionalFacts : ''].filter(Boolean).join('\n\n'),
      sourceContext: caseId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }, [analysisResult, caseContext?.caseId, taskMode, onSaveCaseResult]);



  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_brief'); else persistentStorage.setItem('judicial_deconstruct_brief', opponentBriefText);
  }, [opponentBriefText]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_court'); else persistentStorage.setItem('judicial_deconstruct_court', courtType);
  }, [courtType]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_nature'); else persistentStorage.setItem('judicial_deconstruct_nature', caseNature);
  }, [caseNature]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_response_work_type'); else persistentStorage.setItem('judicial_deconstruct_response_work_type', responseWorkType);
  }, [responseWorkType]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_custom_response_work_type'); else persistentStorage.setItem('judicial_deconstruct_custom_response_work_type', customResponseWorkType);
  }, [customResponseWorkType]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_source_document_type'); else persistentStorage.setItem('judicial_deconstruct_source_document_type', sourceDocumentType);
  }, [sourceDocumentType]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_mandatory_requests'); else persistentStorage.setItem('judicial_deconstruct_mandatory_requests', mandatoryRequests);
  }, [mandatoryRequests]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_position'); else persistentStorage.setItem('judicial_deconstruct_position', ourPosition);
  }, [ourPosition]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_addfacts'); else persistentStorage.setItem('judicial_deconstruct_addfacts', additionalFacts);
  }, [additionalFacts]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem(resultStorageKey); else persistentStorage.setItem(resultStorageKey, analysisResult);
  }, [analysisResult]);
  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('judicial_deconstruct_docname'); else persistentStorage.setItem('judicial_deconstruct_docname', uploadedDocName);
  }, [uploadedDocName]);

  useEffect(() => { clearPersistenceRef.current = false; });

  const clearAllFields = () => {
    resultOperationRef.current += 1;
    setIsLoading(false);
    setDeconstructError('');
    clearPersistenceRef.current = true;
    setOpponentBriefText('');
    setCourtType('');
    setCaseNature('');
    setResponseWorkType('__smart__');
    setCustomResponseWorkType('');
    setSourceDocumentType('');
    setMandatoryRequests('');
    setOurPosition('');
    setAdditionalFacts('');
    setAnalysisResult('');
    setUploadedDocName('');
    persistentStorage.removeItem('judicial_deconstruct_brief');
    persistentStorage.removeItem('judicial_deconstruct_worktype');
    persistentStorage.removeItem('judicial_deconstruct_court');
    persistentStorage.removeItem('judicial_deconstruct_nature');
    persistentStorage.removeItem('judicial_deconstruct_response_work_type');
    persistentStorage.removeItem('judicial_deconstruct_position');
    persistentStorage.removeItem('judicial_deconstruct_addfacts');
    persistentStorage.removeItem('judicial_deconstruct_result');
    persistentStorage.removeItem('judicial_reply_result');
    persistentStorage.removeItem('judicial_deconstruct_docname');
    try { localStorage.removeItem(`amin_ai_job_deconstruct_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`); localStorage.removeItem(`amin_ai_job_reply_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`); } catch {}
    try { const prefix = `amin_legal_followup_deconstruct_` + (String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')) + '_'; for (let i = localStorage.length - 1; i >= 0; i -= 1) { const key = localStorage.key(i); if (key && key.startsWith(prefix)) { localStorage.removeItem(key); localStorage.removeItem(`${key}_pending_job`); } } } catch {}
    resultCaseIdRef.current = null;
    caseResultIdRef.current = null;
    setActiveOutputTab('full');
    setCopied(false);
    onClearCaseSelection?.();
  };

  const [deconstructError, setDeconstructError] = useState<string>('');

  // استرجاع مهمة ذكاء اصطناعي محفوظة مسبقاً إذا تم إعادة فتح الواجهة
  useEffect(() => {
    let active = true;
    const operationId = resultOperationRef.current;
    let jobId = '';
    try {
      const taskJobType = taskMode === 'reply' ? 'reply' : 'deconstruct';
      jobId = localStorage.getItem(`amin_ai_job_${taskJobType}_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`) || '';
    } catch {}
    if (!jobId) return () => { active = false; };
    setIsLoading(true);
    setGenerationStage('drafting');
    setDeconstructError('');
    const taskJobType = taskMode === 'reply' ? 'reply' : 'deconstruct';
    void resumeSavedAiTask(taskJobType, jobId, (chunk) => {
      if (active && operationId === resultOperationRef.current) setAnalysisResult((current) => {
        const next = !current ? chunk : chunk.startsWith(current) ? chunk : current.startsWith(chunk) ? current : current + chunk;
        persistentStorage.setItem(resultStorageKey, next);
        return next;
      });
    }, userId, (stage) => { if (active && operationId === resultOperationRef.current) setGenerationStage(stage === 'reviewing' ? 'reviewing' : 'drafting'); }).then((result) => {
      if (!active || operationId !== resultOperationRef.current) return;
      setAnalysisResult(result);
      persistentStorage.setItem(resultStorageKey, result);
    }).catch((err: any) => {
      if (active && operationId === resultOperationRef.current) setDeconstructError(err?.message || 'تعذر استعادة المهمة المحفوظة.');
    }).finally(() => {
      if (active && operationId === resultOperationRef.current) setIsLoading(false);
    });
    return () => { active = false; };
  }, [userId, taskMode]);

  const handleDeconstruct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUploadingDoc) return;
    if (!opponentBriefText.trim()) {
      setDeconstructError('يرجى إدراج المستند أو النص المراد فحصه، أو رفع ملف وورد أو بي دي إف أو صورة.');
      return;
    }

    resultCaseIdRef.current = caseContext?.caseId || null;
    caseResultIdRef.current = caseContext?.caseId ? `result-${caseContext.caseId}-${taskMode}-${Date.now()}` : null;
    if (caseContext?.caseId && opponentBriefText.trim()) {
      const alreadyStored = (caseContext.materials || []).some((item) => item.content === opponentBriefText.trim());
      if (!alreadyStored) {
        onSaveCaseMaterial?.({
          id: `material-${caseContext.caseId}-${Date.now()}`,
          kind: 'opponent_pleading',
          title: uploadedDocName || (taskMode === 'reply' ? 'مستند مقدم للرد' : 'مستند مقدم للتفنيد'),
          content: opponentBriefText.trim(),
          sourceView: 'deconstruction',
          capturedAt: new Date().toISOString(),
        });
      }
    }
    const operationId = ++resultOperationRef.current;
    setIsLoading(true);
    setGenerationStage('drafting');
    setDeconstructError('');
    setAnalysisResult('');
    try {
      const result = await deconstructBrief({
        taskMode,
        opponentBriefText,
        courtType,
        caseNature,
        judicialWorkType: responseWorkType === '__custom__' ? customResponseWorkType.trim() : (responseWorkType === '__smart__' ? '' : responseWorkType),
        sourceDocumentType,
        mandatoryRequests,
        ourPosition,
        additionalFacts,
        caseContext,
        userId,
      }, (chunk) => {
        if (operationId === resultOperationRef.current) setAnalysisResult((current) => {
          const next = current + chunk;
          persistentStorage.setItem(resultStorageKey, next);
          return next;
        });
      }, (stage) => { if (operationId === resultOperationRef.current) setGenerationStage(stage === 'reviewing' ? 'reviewing' : 'drafting'); });
      if (result && operationId === resultOperationRef.current) {
        setAnalysisResult(result);
      }
    } catch (err: any) {
      if (operationId !== resultOperationRef.current) return;
      console.warn('Deconstruct error:', err);
      setDeconstructError(err?.message || 'تعذر استكمال فحص المستند.');
    } finally {
      if (operationId === resultOperationRef.current) setIsLoading(false);
    }
  };

  const extractTableSection = (text: string) => {
    const lines = text.split('\n');
    const tableLines = lines.filter((l) => l.trim().startsWith('|'));
    if (tableLines.length > 1) {
      return tableLines.join('\n');
    }
    return '';
  };

  const extractCounterBrief = (text: string) => {
    const markers = [
      '12- [الإجراء أو العمل القضائي الأنسب]:',
      '[الإجراء أو العمل القضائي الأنسب]:',
      '12- [المذكرة المقابلة المقترحة]:',
      '2- [المذكرة المقابلة المقترحة]:',
      '[المذكرة المقابلة المقترحة]:',
      'باسم الشعب',
      'مذكرة بدفوع'
    ];
    for (const m of markers) {
      const idx = text.indexOf(m);
      if (idx !== -1) {
        return text.substring(idx);
      }
    }
    return text;
  };

  const extractDeconstructOnly = (text: string) => {
    const markers = [
      '12- [الإجراء أو العمل القضائي الأنسب]:',
      '[الإجراء أو العمل القضائي الأنسب]:',
      '12- [المذكرة المقابلة المقترحة]:',
      '12- المذكرة المقابلة المقترحة:',
      '2- [المذكرة المقابلة المقترحة]:',
      '[المذكرة المقابلة المقترحة]:',
    ];
    const indexes = markers
      .map((marker) => text.indexOf(marker))
      .filter((idx) => idx !== -1);
    const idx = indexes.length ? Math.min(...indexes) : -1;
    if (idx !== -1) {
      return text.substring(0, idx).trim();
    }
    return text;
  };

  const extractProposedWorkType = (text: string) => {
    const match = text.match(/(?:نوع العمل القضائي الأنسب المقترح|نوع العمل القضائي المقابل المقترح|نوع المستند المقابل المقترح)\s*[:：-]\s*([^\n]+)/i);
    return match?.[1]?.trim() || '';
  };

  const displayedContent = () => {
    if (activeOutputTab === 'counterBrief') {
      return extractCounterBrief(analysisReport);
    }
    if (activeOutputTab === 'analysis') {
      return extractDeconstructOnly(analysisReport);
    }
    if (activeOutputTab === 'table') {
      const tbl = extractTableSection(analysisReport);
      return tbl || analysisReport;
    }
    return analysisReport;
  };

  const copyResult = async () => {
    const textToCopy = displayedContent();
    if (!textToCopy) return;
    const ok = await copyTextSafely(textToCopy);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const exportToWord = () => {
    const content = displayedContent();
    if (!content) return;
    exportLegalDocToWord(content, 'تقرير_تفكيك_مذكرة_الخصم');
  };

  const handlePrint = () => {
    window.print();
  };

  const shareResult = async () => {
    const shareText = displayedContent();
    if (!shareText) return;
    await shareLegalDoc(shareText, 'تقرير تفنيد والرد على المستندات', () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-3 sm:py-5 space-y-4 sm:space-y-5" style={{ fontFamily: 'Cairo, sans-serif' }}>
      {/* Top Judicial Banner */}
      <div className="bg-[#0f172a] border-2 border-[#b45309] rounded-2xl p-4 sm:p-5 shadow-xl">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 flex-shrink-0">
              <Crosshair className="w-5 h-5 sm:w-6 sm:h-6 text-amber-400" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-xl font-bold text-white">
                  {taskMode === 'reply' ? 'الرد على المستندات' : 'التفنيد والرد على المستندات'}
                </h2>
                <span className="text-[11px] bg-[#b45309]/30 text-amber-300 px-2 py-0.5 rounded border border-[#b45309] font-semibold">
                  تحليل استراتيجي متقدم
                </span>
                <span className="text-[11px] bg-emerald-950 text-emerald-300 px-2 py-0.5 rounded border border-emerald-500 font-semibold">
                  صياغة الرد المقابل فوراً
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-300 mt-1">
                الصق المستند أو ارفعه بصيغة وورد أو ملف بي دي إف، وسيتم تفنيد محتواه واستخراج نقاط الضعف وإعداد الرد القانوني المناسب.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {caseContext?.caseId && (
              <button
                type="button"
                onClick={() => onSaveCase?.()}
                className="px-3.5 py-2 rounded-xl bg-sky-800 hover:bg-sky-700 text-white text-xs font-bold flex items-center gap-1.5 border border-sky-500/40 transition-colors whitespace-nowrap cursor-pointer"
                title="حفظ ملف القضية ومستنداته ونتائجه"
              >
                <Save className="w-4 h-4" />
                <span>حفظ ملف القضية</span>
              </button>
            )}
            <button
              type="button"
              onClick={clearAllFields}
              className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-rose-950 text-slate-200 hover:text-rose-200 text-xs font-semibold flex items-center gap-1.5 border border-slate-700 hover:border-rose-500/50 transition-colors whitespace-nowrap cursor-pointer"
              title="تفريغ الحقول"
            >
              <RotateCcw className="w-4 h-4 text-slate-400" />
              <span>تفريغ الحقول</span>
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
        {/* Input Panel (5 cols) */}
        <div className="lg:col-span-5 bg-[#0f172a] border border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xl text-white space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <h3 className="font-bold text-white text-sm flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#b45309]" />
              <span>المستند المقدم للفحص وبيانات القضية</span>
            </h3>
            <span className="text-[11px] text-amber-300 bg-amber-950/60 px-2 py-0.5 rounded border border-amber-500/30">
              بيانات الإدخال
            </span>
          </div>

          {caseContext?.caseId && (
            <details className="rounded-xl border border-sky-500/30 bg-slate-950/70 p-3 space-y-3">
              <summary className="cursor-pointer list-none flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-sky-200">
                <span>سجل القضية المحفوظ — {caseContext.caseTitle || 'قضية محددة'}</span>
                <span className="text-[10px] font-normal text-slate-400">{caseHistoryEntries.length} مادة ونتيجة · اضغط لعرض السجل الكامل</span>
              </summary>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-sky-200">السجل الكامل للقضية — من أول مستند حتى آخر إجراء</h4>
                <span className="text-[10px] text-slate-400">
                  {caseHistoryEntries.length} مادة ونتيجة محفوظة
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg bg-slate-900/80 p-3 text-[11px] text-slate-300">
                <div>القضية: <b>{caseContext.caseTitle || 'غير محدد'}</b></div>
                <div>رقم الدعوى: <b>{caseContext.caseNumber || 'غير محدد'}</b></div>
                <div>المحكمة والدائرة: <b>{[caseContext.court, caseContext.circuit].filter(Boolean).join(' — ') || 'غير محدد'}</b></div>
                <div>الموكل: <b>{caseContext.clientName || 'غير محدد'}</b></div>
                <div>الخصم: <b>{caseContext.opponentName || 'غير محدد'}</b></div>
                <div>الجلسة القادمة: <b>{caseContext.sessionDate || 'غير محددة'}</b></div>
                <div className="sm:col-span-2">طبيعة الدعوى: <b>{caseContext.caseNature || 'غير محددة'}</b></div>
                <div>صفة الموكل: <b>{caseContext.clientRole || 'غير محددة'}</b></div>
                <div>نوع المستند المطلوب: <b>{caseContext.selectedDocumentType || 'غير محدد'}</b></div>
                <div>مرحلة الدعوى: <b>{caseContext.proceduralStage || 'غير محددة'}</b></div>
                <div>هدف الموكل: <b>{caseContext.clientGoals || 'غير محدد'}</b></div>
              </div>
              <div className="space-y-2 rounded-lg border border-white/10 bg-slate-900/80 p-3">
                <div>
                  <h5 className="text-[11px] font-bold text-sky-200">الدفوع المحفوظة</h5>
                  <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-6 text-slate-200">{caseContext.defenses || 'لا توجد دفوع محفوظة.'}</pre>
                </div>
                <div>
                  <h5 className="text-[11px] font-bold text-sky-200">الطلبات المحفوظة</h5>
                  <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-6 text-slate-200">{caseContext.requests || 'لا توجد طلبات محفوظة.'}</pre>
                </div>
                {(caseContext.verificationNotes || []).length > 0 && (
                  <div>
                    <h5 className="text-[11px] font-bold text-amber-200">ملاحظات التحقق</h5>
                    <pre className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-6 text-slate-200">{caseContext.verificationNotes.join('\n')}</pre>
                  </div>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                السجل مرتب زمنيًا، ومحتوياته كاملة ظاهرة هنا. عند إجراء تفنيد جديد يُرسل ملف القضية السابق كله مع المستند الحالي، حتى يستمر العمل على القضية نفسها ولا يبدأ من الصفر.
              </p>
              <div className="space-y-3">
                {caseHistoryEntries.map((entry, index) => (
                  <article key={entry.id} className="rounded-lg border border-white/10 bg-slate-900/80 p-3">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="font-bold text-sky-200">#{index + 1} — {entry.category}</span>
                      <span className="text-slate-300">{entry.title}</span>
                      <span className="text-slate-500">{entry.date ? new Date(entry.date).toLocaleString('ar-EG') : 'تاريخ غير محدد'}</span>
                    </div>
                    <pre className="mt-2 whitespace-pre-wrap break-words text-[11px] leading-6 text-slate-200">{entry.content}</pre>
                  </article>
                ))}
              </div>
              {!caseHistoryEntries.length && (
                <p className="text-[11px] text-slate-500">لا توجد مستندات أو نتائج سابقة في ملف القضية حتى الآن.</p>
              )}
            </details>
          )}

          {/* Immediate Auto-Paste File Upload Zone */}
          <FileUploadZone
            userId={userId}
            recoveryScope="deconstruct"
            onProcessingChange={setIsUploadingDoc}
            onTextExtracted={(text, fileName) => {
              const trimmed = text.trim();
              if (!trimmed) return;
              setOpponentBriefText((prev) => {
                const updated = prev ? `${prev}\n\n========================================\n[مستند: ${fileName}]:\n${trimmed}` : trimmed;
                persistentStorage.setItem('judicial_deconstruct_brief', updated);
                return updated;
              });
              setUploadedDocName((prev) => {
                const updatedDoc = prev ? `${prev} | ${fileName}` : fileName;
                persistentStorage.setItem('judicial_deconstruct_docname', updatedDoc);
                return updatedDoc;
              });
              if (caseContext?.caseId) {
                onSaveCaseMaterial?.({
                  id: `material-${caseContext.caseId}-${Date.now()}`,
                  kind: 'supporting_document',
                  title: fileName || 'مستند مرفوع',
                  content: trimmed,
                  sourceView: 'deconstruction',
                  capturedAt: new Date().toISOString(),
                });
              }
            }}
            title="رفع المستند المقدم للفحص (وورد / بي دي إف / صور)"
            description="ارفع أي مستند قضائي أو رسمي أو عقد أو محضر أو صحيفة أو حافظة أو إنذار؛ وسيُصنّف نوعه من محتواه ما لم تحدده."
          />

          {uploadedDocName && (
            <div className="flex items-center justify-between bg-emerald-950/60 border border-emerald-500/40 rounded-xl px-3 py-2 text-xs text-emerald-300">
              <span className="font-semibold truncate">الملف المرفق: {uploadedDocName}</span>
              <button
                type="button"
                onClick={() => {
                  setUploadedDocName('');
                  setOpponentBriefText('');
                  persistentStorage.removeItem('judicial_deconstruct_brief');
                  persistentStorage.removeItem('judicial_deconstruct_docname');
                }}
                className="text-rose-400 hover:text-rose-300 text-[11px] font-bold underline cursor-pointer ml-2 flex-shrink-0"
              >
                حذف المستند
              </button>
            </div>
          )}

          <form onSubmit={handleDeconstruct} className="space-y-4 text-sm">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-amber-300">
                  نص المستند أو المراسلة أو الإجراء المراد فحصه:
                </label>
                <div className="flex items-center gap-2">
                  <VoiceDictateButton
                    onTranscript={(text) => {
                      setOpponentBriefText((prev) => {
                        const updated = prev ? `${prev} ${text}` : text;
                        persistentStorage.setItem('judicial_deconstruct_brief', updated);
                        return updated;
                      });
                    }}
                    title="إملاء نص المستند المقدم للفحص"
                  />
                  <span className="text-[11px] text-slate-400 font-mono">
                    {opponentBriefText.length} حرف
                  </span>
                </div>
              </div>
              <textarea
                rows={8}
                value={opponentBriefText}
                onChange={(e) => setOpponentBriefText(e.target.value)}
                placeholder="الصق نص المستند هنا أو ارفع ملف وورد أو بي دي إف أو صورة. قد يكون إنذارًا أو صحيفة دعوى أو حافظة أو مذكرة أو غير ذلك..."
                className="w-full bg-slate-900 border border-slate-700 rounded-xl p-3 text-white text-xs sm:text-sm font-sans leading-relaxed focus:outline-none focus:border-[#b45309]"
              ></textarea>
            </div>

            <div className="bg-slate-900/90 border border-amber-600/40 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <label className="block text-xs font-bold text-amber-300 flex items-center gap-1.5">
                  <Scale className="w-3.5 h-3.5 text-amber-400" />
                  <span>مهمة التفنيد والرد</span>
                </label>
                <span className="text-[10px] bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded border border-amber-500/30 font-bold">
                  اختيار المرجع تلقائياً
                </span>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                يفحص المساعد خزنة الحساب الحالي تلقائياً بحثاً عن نموذج مطابق أو قريب ومفيد. وإذا لم يجد نموذجاً مناسباً، ينشئ التفنيد والرد من الصفر دون توقف ودون طلب اختيار نموذج.
              </p>
              <div className="space-y-3 mt-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">نوع المستند المقدم للفحص (اختياري — اتركه فارغًا ليصنّفه المساعد):</label>
                  <input
                    type="text"
                    value={sourceDocumentType}
                    onChange={(e) => setSourceDocumentType(e.target.value)}
                    placeholder="مثال: إنذار رسمي، صحيفة دعوى، حافظة مستندات، حكم، تقرير خبير..."
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white text-xs focus:outline-none focus:border-[#b45309]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">نوع المستند الذي تريد إنشاءه بناءً على الفحص:</label>
                  <select
                    value={responseWorkType}
                    onChange={(e) => setResponseWorkType(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white text-xs focus:outline-none focus:border-[#b45309]"
                  >
                    <option value="__smart__">يحدده العقل القانوني وفق الأوراق والمرحلة</option>
                    <option value="مذكرة بدفاع">مذكرة بدفاع</option>
                    <option value="مذكرة رد وتعقيب">مذكرة رد وتعقيب</option>
                    <option value="مذكرة ختامية أو تكميلية">مذكرة ختامية أو تكميلية</option>
                    <option value="صحيفة دعوى">صحيفة دعوى</option>
                    <option value="صحيفة استئناف أو أسباب استئناف">صحيفة استئناف أو أسباب استئناف</option>
                    <option value="صحيفة طعن بالنقض أو مذكرة بأسبابه">صحيفة طعن بالنقض أو مذكرة بأسبابه</option>
                    <option value="حافظة مستندات">حافظة مستندات</option>
                    <option value="إنذار رسمي على يد محضر">إنذار رسمي على يد محضر</option>
                    <option value="تظلم من قرار إداري">تظلم من قرار إداري</option>
                    <option value="صحيفة دعوى أو طلب أمام مجلس الدولة">صحيفة دعوى أو طلب أمام مجلس الدولة</option>
                    <option value="مرافعة شفوية جنائية">مرافعة شفوية جنائية</option>
                    <option value="مرافعة شفوية مدنية أو إدارية">مرافعة شفوية مدنية أو إدارية</option>
                    <option value="طلب عارض أو طلب إثبات">طلب عارض أو طلب إثبات</option>
                    <option value="طلب وقف تنفيذ">طلب وقف تنفيذ</option>
                    <option value="إجراء أو مستند قضائي آخر">إجراء أو مستند قضائي آخر</option>
                    <option value="__custom__">نوع آخر أكتبه بنفسي</option>
                  </select>
                  {responseWorkType === '__custom__' && (
                    <input
                      type="text"
                      value={customResponseWorkType}
                      onChange={(e) => setCustomResponseWorkType(e.target.value)}
                      placeholder="اكتب الاسم الدقيق للمستند أو العمل القضائي"
                      className="mt-2 w-full bg-slate-950 border border-amber-500/50 rounded-lg px-3 py-2 text-white text-xs focus:outline-none focus:border-[#b45309]"
                    />
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">الطلبات الإلزامية التي يجب الحفاظ عليها (اختياري):</label>
                  <textarea
                    rows={2}
                    value={mandatoryRequests}
                    onChange={(e) => setMandatoryRequests(e.target.value)}
                    placeholder="اكتب الطلبات التي لا يجوز حذفها أو تغييرها. اتركه فارغًا ليقترح المساعد الطلبات المناسبة التي تسندها الأوراق."
                    className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-white text-xs focus:outline-none focus:border-[#b45309]"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  المحكمة المنظورة أمامها:
                </label>
                <input
                  type="text"
                  value={courtType}
                  onChange={(e) => setCourtType(e.target.value)}
                  placeholder="مثال: محكمة استئناف القاهرة..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white text-xs focus:outline-none focus:border-[#b45309]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  موقفنا باختصار (طلب الرد):
                </label>
                <input
                  type="text"
                  value={ourPosition}
                  onChange={(e) => setOurPosition(e.target.value)}
                  placeholder="مثال: رفض الدعوى لعدم الصحة..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-white text-xs focus:outline-none focus:border-[#b45309]"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-slate-300">
                  وقائع وأدلة إضافية لصالحنا (اختياري):
                </label>
                <VoiceDictateButton
                  onTranscript={(text) => {
                    setAdditionalFacts((prev) => (prev ? `${prev} ${text}` : text));
                  }}
                  title="إملاء وقائع إضافية"
                />
              </div>
              <textarea
                rows={2}
                value={additionalFacts}
                onChange={(e) => setAdditionalFacts(e.target.value)}
                placeholder="أي مستندات أو إيصالات سداد أو وقائع إضافية ترغب في استخدامها للدفاع..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white text-xs focus:outline-none focus:border-[#b45309]"
              ></textarea>
            </div>


            <button
              type="submit"
              disabled={isLoading || isUploadingDoc}
              className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#b45309] via-amber-600 to-[#b45309] hover:from-amber-600 hover:to-amber-700 text-white font-bold text-sm sm:text-base shadow-xl shadow-[#b45309]/30 border border-amber-400/50 flex items-center justify-center gap-2 transition-all disabled:opacity-50 cursor-pointer active:scale-[0.98]"
            >
              {isUploadingDoc ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin text-amber-200" />
                  <span>جاري معالجة المستند...</span>
                </>
              ) : isLoading ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin text-amber-200" />
                  <span>جاري فحص المستند وتحليل الموقف وتحديد الإجراء المناسب...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-5 h-5 text-amber-200" />
                  <span>{taskMode === 'reply' ? 'الرد على المستندات' : 'التفنيد والرد على المستندات'}</span>
                </>
              )}
            </button>
          </form>
        </div>

        {/* Output Panel (7 cols) */}
        <div className="lg:col-span-7 flex flex-col gap-3">
          <div className="bg-[#0f172a] border-2 border-[#b45309] rounded-2xl p-4 sm:p-5 shadow-2xl flex-1 flex flex-col min-h-[520px] sm:min-h-[680px]">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-amber-950/80 border border-amber-500/40 flex items-center justify-center text-amber-400">
                  <FileCheck className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base">
                    تقرير التفكيك والتوصية بالعمل القضائي المناسب
                  </h3>
                  <span className="text-[11px] text-slate-400">
                    تشخيص القضية وتحديد الإجراء أو المستند الأنسب
                  </span>
                  {analysisResult && (transferSections.sourceDocumentType || transferSections.documentType) && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {transferSections.sourceDocumentType && (
                        <span className="rounded-lg border border-sky-500/30 bg-sky-950/40 px-2 py-1 text-[11px] text-sky-200">
                          المستند محل الفحص: {transferSections.sourceDocumentType}
                        </span>
                      )}
                      {(responseWorkType === '__custom__' ? customResponseWorkType.trim() : responseWorkType !== '__smart__' ? responseWorkType : transferSections.documentType) && (
                        <span className="rounded-lg border border-emerald-500/30 bg-emerald-950/40 px-2 py-1 text-[11px] text-emerald-200">
                          المستند المطلوب تنفيذه: {responseWorkType === '__custom__' ? (customResponseWorkType.trim() || transferSections.documentType) : responseWorkType !== '__smart__' ? responseWorkType : transferSections.documentType}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {analysisResult && (
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={copyResult}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer border border-slate-700 shadow-sm"
                    title="نسخ"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'تم النسخ!' : 'نسخ النص'}</span>
                  </button>
                  <button
                    onClick={exportToWord}
                    className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-md transition-colors cursor-pointer"
                    title="تصدير بصيغة وورد (.doc)"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>تصدير وورد (.doc)</span>
                  </button>
                  <button
                    onClick={handlePrint}
                    className="px-3 py-1.5 rounded-lg bg-[#b45309] hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-md transition-colors cursor-pointer"
                    title="طباعة / ملف بي دي إف"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>طباعة / ملف بي دي إف</span>
                  </button>
                  {onSwitchTab && (
                    <button
                      onClick={() => {
                        if (onTransferToDrafting) {
                          const selectedResponseType =
                            responseWorkType === '__custom__'
                              ? customResponseWorkType.trim()
                              : responseWorkType !== '__smart__'
                                ? responseWorkType
                                : transferSections.documentType || '';
                          if (!selectedResponseType.trim()) {
                            window.alert('لم يتحدد نوع المستند المطلوب من نتيجة التفنيد. راجع التقرير أو حدده يدويًا قبل النقل إلى التنفيذ.');
                            return;
                          }
                          const extractedFacts = transferSections.facts || [
                            additionalFacts.trim() ? '[وقائع ومعلومات إضافية قدمها المحامي]:\n' + additionalFacts.trim() : '',
                            opponentBriefText.trim()
                              ? '[النص الأصلي للمستند المقدم — مصدر لما يتضمنه من ادعاءات وبيانات، وليس دليلاً منفرداً على ثبوتها]:\n' + opponentBriefText.trim()
                              : '',
                          ].filter(Boolean).join('\n\n');
                          const draftingBrief = transferSections.defenses || [
                            '[شرح موضوع النزاع ونتيجة التفنيد والدفوع المقترحة — تُراجع على ضوء المستندات ولا تُنقل كوقائع مستقلة]:',
                            analysisReport,
                          ].filter(Boolean).join('\n\n');
                          onTransferToDrafting({
                            facts: extractedFacts,
                            defenses: draftingBrief,
                            documentType: selectedResponseType,
                            sourceDocumentType: transferSections.sourceDocumentType || sourceDocumentType,
                            mandatoryRequests,
                            draftingRequests: transferSections.requests || mandatoryRequests,
                            executionReport: [legalStrategyRecommendation, analysisReport].filter(Boolean).join('\n\n'),
                            caseNature,
                            analysisContext: [legalStrategyRecommendation, analysisReport].filter(Boolean).join('\n\n'),
                            sourceDocumentText: opponentBriefText,
                          });
                        }
                        onSwitchTab('draft');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-amber-300 text-xs font-bold flex items-center gap-1 border border-slate-700 transition-colors cursor-pointer"
                      title="نقل إلى الصياغة الشاملة"
                    >
                      <span>نقل للصياغة</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {legalStrategyRecommendation && (
              <div className="no-print mb-3 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-right">
                <div className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-200">
                  <Sparkles className="h-4 w-4" />
                  <span>التوصية الاستراتيجية للمحامي — خارج التقرير</span>
                </div>
                <div className="whitespace-pre-wrap text-xs leading-7 text-slate-200">{legalStrategyRecommendation}</div>
              </div>
            )}

            {analysisResult && (
              <AppliedRulesAuditBadge
                workType="فحص المستند وتفنيده والرد عليه"
                courtType={courtType}
                customInstructions="تفكيك ادعاءات الخصم والرد وفق الأصول القضائية"
              />
            )}

            {analysisResult && (
              <div className="bg-slate-900 border border-slate-800 rounded-xl p-1.5 mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    onClick={() => setActiveOutputTab('full')}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                      activeOutputTab === 'full'
                        ? 'bg-[#b45309] text-white shadow'
                        : 'text-slate-300 hover:text-white hover:bg-slate-800'
                    }`}
                  >
                    <ListOrdered className="w-3.5 h-3.5" />
                    <span>التقرير كاملاً</span>
                  </button>
                  <button
                    onClick={() => setActiveOutputTab('counterBrief')}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                      activeOutputTab === 'counterBrief'
                        ? 'bg-emerald-700 text-white shadow'
                        : 'text-slate-300 hover:text-white hover:bg-slate-800'
                    }`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>الإجراء أو المستند المقترح فقط</span>
                  </button>
                  <button
                    onClick={() => setActiveOutputTab('analysis')}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                      activeOutputTab === 'analysis'
                        ? 'bg-rose-700 text-white shadow'
                        : 'text-slate-300 hover:text-white hover:bg-slate-800'
                    }`}
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    <span>التحليل والتفكيك فقط</span>
                  </button>
                  <button
                    onClick={() => setActiveOutputTab('table')}
                    className={`px-3 py-1.5 rounded-lg font-bold transition-all flex items-center gap-1.5 cursor-pointer ${
                      activeOutputTab === 'table'
                        ? 'bg-blue-700 text-white shadow'
                        : 'text-slate-300 hover:text-white hover:bg-slate-800'
                    }`}
                  >
                    <Table className="w-3.5 h-3.5" />
                    <span>جدول الثغرات</span>
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <div className="flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5">
                    <button
                      type="button"
                      onClick={() => setFontSizePt((prev) => Math.max(14, prev - 1))}
                      className="p-1 hover:bg-slate-800 rounded text-slate-300 cursor-pointer"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2 text-xs font-bold text-amber-300 font-mono">
                      {fontSizePt}pt
                    </span>
                    <button
                      type="button"
                      onClick={() => setFontSizePt((prev) => Math.min(26, prev + 1))}
                      className="p-1 hover:bg-slate-800 rounded text-slate-300 cursor-pointer"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsLiveEditing(!isLiveEditing)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      isLiveEditing ? 'bg-amber-600 text-white' : 'bg-slate-800 text-slate-300 border border-slate-700'
                    }`}
                  >
                    {isLiveEditing ? 'معاينة القراءة' : 'تعديل النص مباشرة'}
                  </button>
                </div>
              </div>
            )}

            <div className="flex-1 bg-[#1e293b] border-2 border-slate-700/80 rounded-2xl p-4 sm:p-6 overflow-y-auto max-h-[850px] shadow-inner text-slate-100">
              {isLoading ? (
                <div className="h-full flex flex-col items-center justify-center py-24 sm:py-28 text-center gap-4">
                  <div className="w-16 h-16 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 animate-pulse">
                    <Crosshair className="w-8 h-8" />
                  </div>
                  <div>
                    <h4 className="text-white font-bold text-base mb-1">
                      {generationStage === 'reviewing' ? 'انتهت مرحلة التفنيد وإعداد الرد — جارٍ الآن إجراء المراجعة القانونية...' : 'جارٍ تفكيك ادعاءات الخصم وإعداد الرد...'}
                    </h4>
                    <p className="text-xs text-slate-400 max-w-md">
                      {generationStage === 'reviewing' ? 'يفحص أمين المواد القانونية والأحكام ومدى انطباقها قبل اعتماد النتيجة.' : 'يحلل المستندات ويعد الدفوع والردود؛ ثم تبدأ المراجعة القانونية تلقائياً.'}
                    </p>
                  </div>
                  <Loader2 className="w-6 h-6 animate-spin text-amber-400 mt-2" />
                </div>
              ) : analysisResult ? (
                isLiveEditing ? (
                  <textarea
                    rows={26}
                    value={analysisReport}
                    onChange={(e) => {
                      const updated = combineLegalStrategyOutput(legalStrategyRecommendation, e.target.value);
                      setAnalysisResult(updated);
                      persistentStorage.setItem(resultStorageKey, updated);
                    }}
                    className="w-full p-4 border border-amber-500/60 rounded-xl text-white bg-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500 font-sans"
                    style={{
                      fontSize: `${fontSizePt}pt`,
                      lineHeight: 2.2,
                    }}
                  ></textarea>
                ) : (
                  <div
                    className="whitespace-pre-wrap text-justify tracking-wide leading-[2.4] select-text selection:bg-amber-500/40 selection:text-white"
                    style={{
                      fontFamily:
                        fontFamily === 'traditional'
                          ? "'Traditional Arabic', 'Amiri', serif"
                          : "'Amiri', serif",
                      fontSize: `${fontSizePt}pt`,
                    }}
                  >
                    {displayedContent()}
                  </div>
                )
              ) : deconstructError ? (
                <div className="h-full flex flex-col items-center justify-center py-16 sm:py-20 text-center gap-3 max-w-md mx-auto">
                  <div className="w-14 h-14 rounded-2xl bg-rose-950/60 border border-rose-500/50 flex items-center justify-center text-rose-400">
                    <AlertTriangle className="w-8 h-8" />
                  </div>
                  <h4 className="text-base font-bold text-rose-300">
                    تعذر إتمام التفكيك
                  </h4>
                  <p className="text-xs text-rose-200/90 leading-relaxed bg-rose-950/40 p-3 rounded-xl border border-rose-900">
                    {deconstructError}
                  </p>
                  <button
                    type="button"
                    onClick={handleDeconstruct}
                    className="mt-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-600 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>إعادة المحاولة</span>
                  </button>
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center py-24 sm:py-28 text-center text-slate-400 gap-3">
                  <ShieldAlert className="w-14 h-14 text-slate-600" />
                  <h4 className="text-base font-bold text-slate-300">
                    تقرير التفكيك والتوصية بالإجراء القضائي المناسب سيظهر هنا
                  </h4>
                  <p className="text-xs max-w-md leading-relaxed text-slate-400">
                    الصق المستند أو ارفعه ثم اضغط زر {taskMode === 'reply' ? 'الرد على المستندات' : 'التفنيد والرد'}.
                  </p>
                </div>
              )}
            </div>
            <LegalStatuteVerificationReport raw={statuteVerification.report} />

            {analysisResult && (
              <div className="bg-slate-900/90 border border-slate-700/80 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 shadow-md">
                <div className="flex items-center gap-2 text-xs text-amber-300 font-bold">
                  <Sparkles className="w-4 h-4 text-amber-400" />
                  <span>إجراءات سريعة:</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={copyResult}
                    className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-slate-600 shadow"
                    title="نسخ"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-amber-300" />}
                    <span>{copied ? 'تم النسخ!' : 'نسخ النص'}</span>
                  </button>
                  <button
                    onClick={shareResult}
                    className="px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-600 text-white text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow border border-blue-500/50"
                    title="مشاركة"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>مشاركة</span>
                  </button>
                  <button
                    onClick={exportToWord}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 shadow transition-all cursor-pointer"
                    title="تصدير وورد"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>تصدير وورد</span>
                  </button>
                  <button
                    onClick={handlePrint}
                    className="px-3.5 py-1.5 rounded-lg bg-[#b45309] hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1.5 shadow transition-all cursor-pointer"
                    title="طباعة"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>طباعة</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {analysisResult && <LegalFactsCompletenessReview
        sources={[
          { label: 'مستند الخصم محل الفحص', text: opponentBriefText || '' },
          { label: 'وقائع وأدلة إضافية', text: additionalFacts || '' },
          ...(caseContext ? [{ label: 'ملف القضية والمستندات', text: JSON.stringify(caseContext) }] : []),
        ].filter((source) => source.text.trim())}
        generatedText={analysisReport}
        isComplete={!isLoading}
      />}
      {analysisResult && <LegalFollowupChat taskType="deconstruct" userId={userId} originalContext={`${opponentBriefText}\nالمحكمة: ${courtType}\nطبيعة النزاع: ${caseNature}\nموقفنا: ${ourPosition}\nوقائع إضافية: ${additionalFacts}`} result={analysisReport} onResultChange={(nextResult) => { const updated = combineLegalStrategyOutput(legalStrategyRecommendation, nextResult); setAnalysisResult(updated); persistentStorage.setItem(resultStorageKey, updated); }} />}
    </div>
  );
};
