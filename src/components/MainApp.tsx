import React, { useState, useEffect } from 'react';
import { Header } from './Header.tsx';
import { DraftingView } from './DraftingView.tsx';
import { DeconstructView } from './DeconstructView.tsx';
import { SmartDocumentEditor } from './SmartDocumentEditor.tsx';
import { DefensesCodexView } from './DefensesCodexView.tsx';
import { LegalVaultView } from './LegalVaultView.tsx';
import { CommunityWallView } from './CommunityWallView.tsx';
import { ClaudeLegalReviewView } from './ClaudeLegalReviewView.tsx';
import { BroadcastBanner } from './BroadcastBanner.tsx';
import { AdminApiModal } from './AdminApiModal.tsx';
import { DraftingFormData, LegalCaseContext, LegalCaseResult, LegalCaseMaterial, DeconstructionDraftingTransfer } from '../types.ts';
import { listLegalCases, saveLegalCase, deleteLegalCase, LegalCaseRecord } from '../services/legalCaseService.ts';
import { getAllLawModels, syncLegalVaultWithNeon } from '../utils/legalVaultService.ts';
import { UserRole } from '../utils/deviceFingerprint.ts';
import { persistentStorage } from '../utils/persistentStorage.ts';
import { initAnalyticsTracking, stopAnalyticsTracking, recordAnalyticsEvent } from '../services/analyticsService.ts';
import { enableCompletionPushNotifications } from '../services/aiService.ts';
import { Scale, Shield, FolderArchive, AlertTriangle, Megaphone, Save, Trash2 } from 'lucide-react';

interface MainAppProps {
  user: any;
  onLogout: () => void;
}

export const MainApp: React.FC<MainAppProps> = ({ user, onLogout }) => {
  // This application is intentionally lawyer-only. There is no litigant/client role.
  const userRole: UserRole = 'lawyer';

  // Theme Management (Executive Dark Judicial Palette by default)
  const [theme, setTheme] = useState<'warm-light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('judicial_theme');
      if (saved === 'dark' || saved === 'warm-light') return saved;
    } catch {}
    return 'dark';
  });

  useEffect(() => {
    try {
      localStorage.setItem('judicial_theme', theme);
      if (theme === 'dark') {
        document.body.classList.add('dark-theme');
      } else {
        document.body.classList.remove('dark-theme');
      }
    } catch {}
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'warm-light' ? 'dark' : 'warm-light'));
  };

  // Tab State Persistence
  const [activeTab, setActiveTab] = useState<'draft' | 'deconstruct' | 'qualify' | 'editor' | 'defenses' | 'vault' | 'community' | 'claude-review'>(() => {
    try {
      const savedTab = persistentStorage.getItem('judicial_active_tab', '');
      if (savedTab && ['draft', 'deconstruct', 'qualify', 'editor', 'defenses', 'vault', 'community', 'claude-review'].includes(savedTab)) {
        return savedTab === 'draft' ? 'deconstruct' : savedTab === 'qualify' ? 'editor' : savedTab as any;
      }
    } catch {}
    return 'deconstruct';
  });

  const [aiWorkMode, setAiWorkMode] = useState<'deconstruct' | 'reply' | 'drafting'>(() => {
    try {
      const savedMode = persistentStorage.getItem('judicial_ai_work_mode', '');
      if (savedMode === 'deconstruct' || savedMode === 'reply' || savedMode === 'drafting') return savedMode;
      return persistentStorage.getItem('judicial_active_tab', '') === 'draft' ? 'drafting' : 'deconstruct';
    } catch { return 'deconstruct'; }
  });

  useEffect(() => {
    persistentStorage.setItem('judicial_ai_work_mode', aiWorkMode);
  }, [aiWorkMode]);

  useEffect(() => {
    if (activeTab) {
      persistentStorage.setItem('judicial_active_tab', activeTab);
    }
  }, [activeTab]);

  useEffect(() => {
    void initAnalyticsTracking(onLogout);
    return () => stopAnalyticsTracking();
  }, [onLogout]);

  const [isAdminOpen, setIsAdminOpen] = useState<boolean>(false);
  const userId = user?.id || '';
  const userName = user?.name || user?.user_metadata?.full_name || user?.username || 'المستشار القانوني';

  useEffect(() => { void syncLegalVaultWithNeon(userId).catch(error => console.warn('Neon legal vault hydration failed:', error)); }, [userId]);

  const [vaultModelsCount, setVaultModelsCount] = useState<number>(0);

  // Shared form data for cross-tab workflows
  const [draftingData, setDraftingData] = useState<Partial<DraftingFormData>>({});
  const [editorInitialDocument, setEditorInitialDocument] = useState<{ content: string; title: string; revision: number }>({ content: '', title: '', revision: 0 });
  const handleOpenDraftInEditor = (content: string, title = 'مستند قضائي') => {
    setEditorInitialDocument({ content, title, revision: Date.now() });
    setActiveTab('editor');
  };

  const [legalCases, setLegalCases] = useState<LegalCaseRecord[]>([]);
  const [activeCaseId, setActiveCaseId] = useState<string>('');
  const [caseSelectionRevision, setCaseSelectionRevision] = useState(0);
  const [caseStorageStatus, setCaseStorageStatus] = useState<'loading' | 'cloud' | 'local' | 'error'>('loading');

  // Saved-case panels show only after an explicit selection, not on auto-save.
  const [viewedCaseId, setViewedCaseId] = useState('');
  const restoreCaseIntoDrafting = (context: LegalCaseContext) => {
    const orderedMaterials = [...(context.materials || [])].sort((a, b) =>
      new Date(a.capturedAt || 0).getTime() - new Date(b.capturedAt || 0).getTime()
    );
    const completeCaseFacts = orderedMaterials.map((item, index) => [
      `[المادة ${index + 1} — ${item.title || item.kind} — ${item.kind} — ${item.capturedAt || 'تاريخ غير محدد'}]`,
      item.content,
    ].join('\n')).join('\n\n========================================\n\n');
    const caseAnalysisContext = [
      '[ملف القضية المستعاد — كامل البيانات والسجل الزمني دون اختصار]:',
      JSON.stringify(context, null, 2),
      ...(context.priorAnalysis || []).map((item) => `[تحليل سابق - ${item.type}]:\n${item.content}`),
    ].join('\n\n').slice(0, 28000);
    setDraftingData({
      caseTitle: context.caseTitle || '',
      courtType: context.court || '',
      circuit: context.circuit || '',
      caseNumber: context.caseNumber || '',
      clientName: context.clientName || '',
      clientRole: context.clientRole || '',
      opponentName: context.opponentName || '',
      sessionDate: context.sessionDate || '',
      briefType: context.selectedDocumentType || '',
      judicialWorkType: context.selectedDocumentType || '',
      facts: completeCaseFacts,
      defenses: context.defenses || '',
      requests: context.requests || '',
      caseAnalysisContext,
      caseContext: context,
    });
  };

  useEffect(() => {
    let active = true;
    setCaseStorageStatus('loading');
    void listLegalCases(userId).then(({ cases, cloudAvailable }) => {
      if (!active) return;
      setLegalCases(cases);
      setCaseStorageStatus(cloudAvailable ? 'cloud' : 'local');
      // Load the saved-case list without opening the last case automatically.
      // A case enters the drafting form only after the lawyer explicitly selects it.
    }).catch(() => { if (active) setCaseStorageStatus('error'); });
    return () => { active = false; };
  }, [userId]);

  const handleChangeRoleRequest = () => {
    setActiveTab('deconstruct');
  };

  const handleTabChange = (targetTab: 'draft' | 'deconstruct' | 'qualify' | 'editor' | 'defenses' | 'vault' | 'community' | 'claude-review') => {
    if (targetTab === 'qualify') { setActiveTab('editor'); return; }
    if (targetTab === 'draft') {
      setAiWorkMode('drafting');
      setActiveTab('deconstruct');
      return;
    }
    setActiveTab(targetTab);
  };

  useEffect(() => {
    const models = getAllLawModels(userId);
    setVaultModelsCount(models.length);

    (window as any).openAdminModal = () => setIsAdminOpen(true);
  }, [user, userId]);

  const saveCaseResult = (result: LegalCaseResult) => {
    const currentContext = draftingData.caseContext;
    if (!currentContext || currentContext.caseId !== activeCaseId || currentContext.caseId !== result.sourceContext) return;
    const existingResults = Array.isArray(currentContext.results) ? currentContext.results : [];
    const previous = existingResults.find((item) => item.id === result.id);
    if (previous?.content === result.content && previous?.title === result.title) return;
    const nextResult = { ...result, createdAt: previous?.createdAt || result.createdAt, updatedAt: new Date().toISOString() };
    const nextContext: LegalCaseContext = {
      ...currentContext,
      updatedAt: new Date().toISOString(),
      results: [nextResult, ...existingResults.filter((item) => item.id !== result.id)],
    };
    setDraftingData((prev) => prev.caseContext?.caseId === currentContext.caseId ? { ...prev, caseContext: nextContext } : prev);
  };

  const saveCaseMaterial = (material: LegalCaseMaterial) => {
    const currentContext = draftingData.caseContext;
    if (!currentContext || currentContext.caseId !== activeCaseId || !material.content.trim()) return;
    const materials = Array.isArray(currentContext.materials) ? currentContext.materials : [];
    const duplicate = materials.some((item) => item.content === material.content);
    if (duplicate) return;
    const nextContext: LegalCaseContext = {
      ...currentContext,
      updatedAt: new Date().toISOString(),
      materials: [...materials, material],
    };
    setDraftingData((previous) => previous.caseContext?.caseId === currentContext.caseId
      ? { ...previous, caseContext: nextContext }
      : previous);
  };

  const handleSaveCurrentCase = async () => {
    const currentContext = draftingData.caseContext;
    if (!currentContext?.caseId || currentContext.caseId !== activeCaseId) {
      window.alert('أنشئ ملف قضية أو اختر قضية محفوظة أولاً.');
      return;
    }
    const caseTitle = String(draftingData.caseTitle ?? currentContext.caseTitle ?? '').trim();
    const updatedContext: LegalCaseContext = { ...currentContext, caseTitle, updatedAt: new Date().toISOString() };
    setDraftingData((previous) => previous.caseContext?.caseId === updatedContext.caseId
      ? { ...previous, caseTitle, caseContext: updatedContext }
      : previous);
    const { cases, cloudSaved } = await saveLegalCase(userId, updatedContext);
    if (cloudSaved) {
      setLegalCases(cases);
    } else {
      setLegalCases((previous) => {
        const existing = previous.find((row) => row.case_id === updatedContext.caseId);
        const localRecord = {
          case_id: updatedContext.caseId,
          case_data: updatedContext,
          created_at: existing?.created_at || updatedContext.updatedAt,
          updated_at: updatedContext.updatedAt,
        };
        return [localRecord, ...previous.filter((row) => row.case_id !== updatedContext.caseId)];
      });
    }
    setCaseStorageStatus(cloudSaved ? 'cloud' : 'local');
    setActiveCaseId(updatedContext.caseId);
    persistentStorage.setItem(`amin_active_legal_case_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`, updatedContext.caseId);
    window.alert(cloudSaved
      ? 'تم حفظ القضية والنتائج والمستندات المرتبطة بها في التخزين السحابي.'
      : 'تم حفظ القضية والنتائج والمستندات على هذا الجهاز مؤقتًا؛ تعذر الاتصال بالتخزين السحابي.');
  };

  const handleClearCaseSelection = () => {
    // "تفريغ الوقائع" means leave the saved-case workflow entirely, not delete its record.
    setActiveCaseId('');
    setViewedCaseId('');
    persistentStorage.removeItem(`amin_active_legal_case_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`);
    setDraftingData((previous) => ({
      ...previous,
      caseTitle: '',
      caseContext: undefined,
      facts: '',
      defenses: '',
      requests: '',
      caseAnalysisContext: '',
    }));
    setCaseSelectionRevision((value) => value + 1);
  };

  const handleDeleteCurrentCase = async () => {
    if (!activeCaseId || !selectedLegalCase) return;
    const caseName = String(selectedLegalCase.case_data.caseTitle || 'القضية المحددة').trim();
    if (!window.confirm(`هل تريد حذف "${caseName}"؟ سيُحذف ملف القضية وما يتضمنه من نتائج ومستندات محفوظة.`)) return;
    const deletedCaseId = activeCaseId;
    const { cases, cloudDeleted } = await deleteLegalCase(userId, deletedCaseId);
    setLegalCases(cases);
    setCaseStorageStatus(cloudDeleted ? 'cloud' : 'local');
    setActiveCaseId('');
    persistentStorage.removeItem(`amin_active_legal_case_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`);
    setDraftingData((previous) => previous.caseContext?.caseId === deletedCaseId
      ? { ...previous, caseTitle: '', caseContext: undefined }
      : previous);
    setCaseSelectionRevision((value) => value + 1);
    window.alert(cloudDeleted
      ? 'تم حذف ملف القضية المحفوظ.'
      : 'تم إخفاء القضية وحذف نسختها المحلية. سيُعاد محاولة حذف النسخة السحابية عند توفر الاتصال.');
  };

  const createCaseId = () => `case-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const createNewCase = () => {
    const now = new Date().toISOString();
    const caseId = createCaseId();
    const context: LegalCaseContext = {
      schemaVersion: 1, caseId, caseTitle: '', updatedAt: now,
      court: '', circuit: '', caseNumber: '', clientName: '', clientRole: '',
      opponentName: '', caseNature: '', selectedDocumentType: '', sessionDate: '',
      defenses: '', requests: '', proceduralStage: '',
      proceduralStageSource: 'not_provided', clientGoals: '',
      materials: [], results: [], priorAnalysis: [], verificationNotes: [],
    };
    setActiveCaseId(caseId);
    persistentStorage.setItem('amin_active_legal_case_' + String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_'), caseId);
    setDraftingData({ caseTitle: context.caseTitle, caseContext: context, facts: '', defenses: '', requests: '', caseAnalysisContext: '' });
    setCaseSelectionRevision((value) => value + 1);
    setLegalCases((previous) => [{
      case_id: caseId,
      case_data: context,
      created_at: now,
      updated_at: now,
    }, ...previous.filter((row) => row.case_id !== caseId)]);
    setCaseStorageStatus('local');
  };



  const handleDraftFromQualify = (facts: string, qualificationAnalysis = '', clientGoals = '') => {
    const capturedAt = new Date().toISOString();
    const existingCase = activeCaseId && draftingData.caseContext?.caseId === activeCaseId ? draftingData.caseContext : null;
    const caseContext: LegalCaseContext = {
      schemaVersion: 1,
      caseId: existingCase?.caseId || createCaseId(),
      caseTitle: existingCase?.caseTitle || '',
      updatedAt: capturedAt,
      court: existingCase?.court || '',
      circuit: existingCase?.circuit || '',
      caseNumber: existingCase?.caseNumber || '',
      clientName: existingCase?.clientName || '',
      clientRole: existingCase?.clientRole || '',
      opponentName: existingCase?.opponentName || '',
      caseNature: existingCase?.caseNature || '',
      selectedDocumentType: existingCase?.selectedDocumentType || '',
      sessionDate: existingCase?.sessionDate || '',
      defenses: existingCase?.defenses || '',
      requests: draftingRequests || existingCase?.requests || '',
      proceduralStage: existingCase?.proceduralStage || '',
      proceduralStageSource: existingCase?.proceduralStageSource || 'not_provided',
      clientGoals: clientGoals.trim() || existingCase?.clientGoals || '',
      results: existingCase?.results || [],
      materials: [...(existingCase?.materials || []), ...(facts.trim() ? [{
        id: `material-${Date.now()}`,
        kind: 'case_facts',
        title: 'وقائع النزاع المقدمة في مرحلة التكييف',
        content: facts.trim(),
        sourceView: 'qualification',
        capturedAt,
      }] : [])],
      priorAnalysis: [...(existingCase?.priorAnalysis || []), ...(qualificationAnalysis.trim() ? [{
        type: 'qualification',
        content: qualificationAnalysis.trim(),
        capturedAt,
      }] : [])],
      verificationNotes: [...(existingCase?.verificationNotes || []), 'لم تُحدد المرحلة الإجرائية صراحةً؛ يلزم إدخالها أو التحقق منها من ملف القضية.'],
    };
    const caseContextSummary = { schemaVersion: caseContext.schemaVersion, caseId: caseContext.caseId, updatedAt: caseContext.updatedAt, court: caseContext.court, circuit: caseContext.circuit, caseNumber: caseContext.caseNumber, clientName: caseContext.clientName, clientRole: caseContext.clientRole, opponentName: caseContext.opponentName, caseNature: caseContext.caseNature, selectedDocumentType: caseContext.selectedDocumentType, sessionDate: caseContext.sessionDate, defenses: caseContext.defenses, requests: caseContext.requests, proceduralStage: caseContext.proceduralStage, proceduralStageSource: caseContext.proceduralStageSource, clientGoals: caseContext.clientGoals, verificationNotes: caseContext.verificationNotes };
    const caseAnalysisContext = [
      ...(existingCase?.priorAnalysis || []).map((item) => `[تحليل سابق - ${item.type}]:\n${item.content}`),
      '[بيانات ملف القضية المنظمة]:',
      JSON.stringify(caseContextSummary, null, 2),
      '[دراسة الموقف القانوني والبدائل قبل التقاضي — مرجع سابق لا يعاد طباعته كمستند]',
      clientGoals.trim() ? `[هدف الموكل في مرحلة التكييف]:\n${clientGoals.trim()}` : '',
      qualificationAnalysis.trim(),
      'هذه دراسة سابقة للموقف والبدائل ونواقص الأدلة؛ استخدمها كمرجع داخلي فقط، ولا تعِد إخراجها كتقرير أو مستند. يختار المحامي بنفسه نوع المستند القضائي من خيارات الصياغة، ولا تفترض مذكرة دفاع تلقائياً.',
    ].filter(Boolean).join('\n\n').slice(0, 28000);
    setDraftingData((prev) => ({
      ...prev,
      facts,
      caseAnalysisContext,
      caseContext,
    }));
    setCaseSelectionRevision((value) => value + 1);
    setAiWorkMode('drafting');
    setActiveTab('deconstruct');
  };

  const handleInsertDefenseFromCodex = (defenseSnippet: string) => {
    setDraftingData((prev) => ({
      ...prev,
      defenses: prev.defenses
        ? `${prev.defenses}\n\n[دفع قضائي]:\n${defenseSnippet}`
        : `[دفع قضائي]:\n${defenseSnippet}`,
    }));
    setAiWorkMode('drafting');
    setActiveTab('deconstruct');
  };

  const handleUseModelInDrafting = (modelContent: string) => {
    setDraftingData((prev) => ({
      ...prev,
      facts: prev.facts
        ? `${prev.facts}\n\n[نموذج استرشادي]:\n${modelContent.slice(0, 800)}...`
        : `[نموذج استرشادي]:\n${modelContent.slice(0, 800)}...`,
    }));
    setAiWorkMode('drafting');
    setActiveTab('deconstruct');
  };

  const handleTransferFromDeconstruct = (transfer: DeconstructionDraftingTransfer) => {
    const lockedCaseNature = transfer.caseNature?.trim() || '';
    const selectedResponseType = transfer.documentType?.trim() || '';
    const sourceDocumentType = transfer.sourceDocumentType?.trim() || '';
    const judicialSystem = transfer.judicialSystem?.trim() || '';
    const mandatoryRequests = transfer.mandatoryRequests?.trim() || '';
    const draftingRequests = transfer.draftingRequests?.trim() || mandatoryRequests;
    const executionReport = transfer.executionReport?.trim() || transfer.analysisContext?.trim() || '';
    const extractedFacts = transfer.facts?.trim() || [
      '[لم يتوافر حقل مستقل للوقائع المستخلصة؛ النص التالي مصدر أصلي يتضمن ادعاءات الخصم ويجب التحقق منه ولا يعد كله وقائع ثابتة]',
      transfer.sourceDocumentText?.trim() || '',
    ].filter(Boolean).join('\n\n');
    const draftingDefenses = transfer.defenses?.trim() || transfer.analysisContext?.trim() || '';
    const transferInstruction = [
      'وضع المهمة: تنفيذ مباشر لتقرير التفنيد؛ لا تعِد تحليل المستند الأصلي ولا تعِد اختيار نوع المستند أو الاستراتيجية.',
      sourceDocumentType
        ? 'نوع المستند الأصلي الذي تم فحصه: "' + sourceDocumentType + '". لا تخلط بينه وبين المستند المطلوب إنشاؤه.'
        : 'نوع المستند الأصلي كما صنفه التفنيد محفوظ في التقرير المرفق؛ لا تفترض أنه مذكرة.',
      judicialSystem
        ? 'تصنيف جهة القضاء الذي انتهى إليه التفنيد: "' + judicialSystem + '". حافظ على هذا التصنيف في الصياغة، ولا تغيّره إلا إذا كشف مستند أصلي في ملف القضية تعارضاً واضحاً؛ عندئذٍ صرّح بالتعارض ولا تستبدل التصنيف بصمت.'
        : 'تصنيف جهة القضاء غير محسوم في النقل؛ لا تخترع جهة قضائية، واذكر الحاجة إلى استكمال بياناتها.',
      lockedCaseNature
        ? 'طبيعة النزاع التي حددها التفنيد: "' + lockedCaseNature + '". حافظ عليها.'
        : 'طبيعة النزاع غير محسومة صراحةً؛ لا تضف وصفاً غير ثابت.',
      'نوع المستند القضائي المطلوب حصراً: "' + selectedResponseType + '". أنشئ هذا النوع بذاته ولا تستبدله.',
      'التقرير التنفيذي المنقول هو مرجع القرار والتحليل والدفوع والتعليمات؛ استخدمه للتنفيذ ولا تُعد إخراج التقرير.',
      'الطلبات الإلزامية التي أدخلها المحامي يجب نقلها حرفياً ودون حذف أو تغيير: ' + (mandatoryRequests || 'لم يحدد المحامي طلبات إلزامية.'),
      'استخدم الوقائع المستخلصة في حقل الوقائع، والدفوع في حقل أوجه الدفاع، والطلبات المحددة في حقل الطلبات.',
      'إذا كانت هناك طلبات مقترحة في التقرير ولم يحدد المحامي طلبات إلزامية، أدرج فقط ما يسنده الملف مع إبقاء أي طلب مشروط أو غير محسوم واضحاً.',
      'أنشئ المستند المطلوب فقط، ولا تنشئ تقرير تفنيد أو تحليلاً جديداً أو استراتيجية بديلة.',
    ].join('\n');

    const capturedAt = new Date().toISOString();
    const existingCase = activeCaseId && draftingData.caseContext?.caseId === activeCaseId ? draftingData.caseContext : null;
    const caseContext: LegalCaseContext = {
      schemaVersion: 1,
      caseId: existingCase?.caseId || createCaseId(),
      caseTitle: existingCase?.caseTitle || '',
      updatedAt: capturedAt,
      court: existingCase?.court || '',
      circuit: existingCase?.circuit || '',
      caseNumber: existingCase?.caseNumber || '',
      clientName: existingCase?.clientName || '',
      clientRole: existingCase?.clientRole || '',
      opponentName: existingCase?.opponentName || '',
      caseNature: lockedCaseNature || existingCase?.caseNature || '',
      selectedDocumentType: selectedResponseType || existingCase?.selectedDocumentType || '',
      sessionDate: existingCase?.sessionDate || '',
      defenses: draftingDefenses || existingCase?.defenses || '',
      requests: draftingRequests || existingCase?.requests || '',
      proceduralStage: existingCase?.proceduralStage || '',
      proceduralStageSource: existingCase?.proceduralStageSource || 'not_provided',
      clientGoals: existingCase?.clientGoals || '',
      results: existingCase?.results || [],
      materials: [
        ...(existingCase?.materials || []),
        ...(transfer.sourceDocumentText?.trim() ? [{
          id: 'material-opponent-' + Date.now(),
          kind: 'opponent_pleading',
          title: 'المستند الأصلي المقدم للفحص في مرحلة التفنيد',
          content: transfer.sourceDocumentText.trim(),
          sourceView: 'deconstruction',
          capturedAt,
        }] : []),
        ...(extractedFacts.trim() ? [{
          id: 'material-facts-' + Date.now(),
          kind: 'case_facts',
          title: 'الوقائع المستخلصة من التفنيد',
          content: extractedFacts,
          sourceView: 'deconstruction',
          capturedAt,
        }] : []),
      ],
      priorAnalysis: [...(existingCase?.priorAnalysis || []), ...(transfer.analysisContext?.trim() ? [{
        type: 'deconstruction',
        content: transfer.analysisContext.trim(),
        capturedAt,
      }] : [])],
      verificationNotes: [
        ...(existingCase?.verificationNotes || []),
        'بيانات المحكمة ورقم الدعوى وأطرافها وصفة الموكل لا تُستنتج من تقرير التفنيد؛ تُستكمل من ملف القضية.',
        ...(judicialSystem ? ['تصنيف جهة القضاء المنقول من التفنيد: ' + judicialSystem] : []),
        'الوقائع والادعاءات المنقولة من المستند الأصلي تظل خاضعة للتحقق من مصدرها ودلالتها.',
      ],
    };
    const caseContextSummary = {
      schemaVersion: caseContext.schemaVersion,
      caseId: caseContext.caseId,
      updatedAt: caseContext.updatedAt,
      court: caseContext.court,
      circuit: caseContext.circuit,
      caseNumber: caseContext.caseNumber,
      clientName: caseContext.clientName,
      clientRole: caseContext.clientRole,
      opponentName: caseContext.opponentName,
      caseNature: caseContext.caseNature,
      selectedDocumentType: caseContext.selectedDocumentType,
      sessionDate: caseContext.sessionDate,
      defenses: caseContext.defenses,
      requests: caseContext.requests,
      proceduralStage: caseContext.proceduralStage,
      proceduralStageSource: caseContext.proceduralStageSource,
      clientGoals: caseContext.clientGoals,
      verificationNotes: caseContext.verificationNotes,
    };
    const caseAnalysisContext = [
      '[بيانات ملف القضية المنظمة]:',
      JSON.stringify(caseContextSummary, null, 2),
      ...(existingCase?.priorAnalysis || []).map((item) => '[تحليل سابق - ' + item.type + ']:\n' + item.content),
      '',
    ].filter(Boolean).join('\n\n');

    setDraftingData({
      caseTitle: caseContext.caseTitle || '',
      courtType: caseContext.court || '',
      circuit: caseContext.circuit || '',
      caseNumber: caseContext.caseNumber || '',
      clientName: caseContext.clientName || '',
      clientRole: caseContext.clientRole || '',
      opponentName: caseContext.opponentName || '',
      sessionDate: caseContext.sessionDate || '',
      facts: extractedFacts,
      defenses: draftingDefenses,
      requests: caseContext.requests,
      executionMode: 'deconstruction-transfer',
      executionReport,
      sourceDocumentType,
      mandatoryRequests,
      briefType: selectedResponseType || existingCase?.selectedDocumentType || '',
      judicialWorkType: selectedResponseType || existingCase?.selectedDocumentType || '',
      customInstructions: transferInstruction,
      caseAnalysisContext,
      caseContext,
    });
    setCaseSelectionRevision((value) => value + 1);
    setAiWorkMode('drafting');
    setActiveTab('draft');
  };

  const handleEnableNotifications = async () => {
    if (typeof Notification === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      window.alert('هذا المتصفح أو الجهاز لا يدعم إشعارات Push المطلوبة.');
      return;
    }
    if (Notification.permission === 'default') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        window.alert('لم يتم منح إذن الإشعارات. يمكنك تفعيله من إعدادات الموقع في المتصفح.');
        return;
      }
    }
    const result = await enableCompletionPushNotifications();
    if (result === 'enabled') window.alert('تم تفعيل إشعارات انتهاء المهام التي تُعالج على الخادم، وستصلك حتى عند إغلاق التطبيق. استخراج Word المحلي سيعرض إشعارًا إذا ظل التطبيق مفتوحًا أثناء الاستخراج.');
    else if (result === 'unsupported') window.alert('المتصفح أو الجهاز لا يدعم إشعارات Push المطلوبة.');
    else if (result === 'denied') window.alert('إذن الإشعارات مرفوض من إعدادات المتصفح. فعّله للموقع ثم أعد المحاولة.');
    else window.alert('تعذر حفظ اشتراك الإشعارات. تحقق من إعدادات VAPID والاتصال ثم أعد المحاولة.');
  };

  const selectedLegalCase = legalCases.find((row) => row.case_id === activeCaseId) || null;
  const casePreviewMaterial = selectedLegalCase?.case_data?.materials
    ?.slice()
    .reverse()
    .find((item) => item.kind === 'case_facts' || item.kind === 'opponent_pleading' || item.kind === 'supporting_document')
    || selectedLegalCase?.case_data?.materials?.slice().reverse().find((item) => item.kind === 'drafting_snapshot')
    || null;

  return (
    <div
      className={`min-h-screen min-h-[100dvh] flex flex-col font-sans transition-colors duration-200 overflow-x-hidden ${
        theme === 'warm-light'
          ? 'bg-slate-100 text-slate-900 selection:bg-amber-500/30 selection:text-amber-900'
          : 'bg-[#090d16] text-slate-100 selection:bg-[#b45309]/30 selection:text-amber-200'
      }`}
    >
      {/* Main Judicial Header */}
      <Header
        activeTab={activeTab}
        setActiveTab={handleTabChange}
        onOpenAdmin={() => setIsAdminOpen(true)}
        userName={userName}
        vaultModelsCount={vaultModelsCount}
        userRole={userRole || 'lawyer'}
        onChangeRole={handleChangeRoleRequest}
        theme={theme}
        onToggleTheme={toggleTheme}
        onLogout={onLogout}
        onEnableNotifications={handleEnableNotifications}
      />

      {/* Admin Control Modal */}
      <AdminApiModal
        isOpen={isAdminOpen}
        onClose={() => setIsAdminOpen(false)}
      />

      {/* Global Broadcast Announcement from Admin */}
      <BroadcastBanner onSwitchTab={handleTabChange} />

      
        <div className="mx-auto w-full max-w-7xl px-3 pt-3">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-black/10 p-3">
            <label htmlFor="amin-active-legal-case" className="text-sm font-semibold">ملف القضية النشط</label>
            <button type="button" onClick={createNewCase} className="rounded-lg border border-emerald-500/40 bg-emerald-800 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700">إنشاء ملف قضية</button>
            {selectedLegalCase && <button type="button" onClick={() => void handleDeleteCurrentCase()} className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-900 px-3 py-2 text-xs font-bold text-white hover:bg-rose-800"><Trash2 className="h-3.5 w-3.5" /> حذف القضية</button>}
            <select
              id="amin-active-legal-case"
              value={activeCaseId && viewedCaseId === activeCaseId ? activeCaseId : ''}
              onChange={(event) => {
                const selectedId = event.target.value;
                setActiveCaseId(selectedId);
                setViewedCaseId(selectedId);
                persistentStorage.setItem(`amin_active_legal_case_${String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')}`, selectedId);
                const selected = legalCases.find((row) => row.case_id === selectedId);
                if (selected) {
                  restoreCaseIntoDrafting(selected.case_data);
                  setCaseSelectionRevision((value) => value + 1);
                }
              }}
              className="min-w-0 flex-1 rounded-lg border border-white/15 bg-slate-900 px-3 py-2 text-sm text-white"
            >
              <option value="">اختر ملف قضية محفوظًا</option>
              {legalCases.map((row) => (
                <option key={row.case_id} value={row.case_id}>
                  {[row.case_data.caseTitle, row.case_data.caseNumber, row.case_data.clientName, row.case_data.caseNature].filter(Boolean).join(' — ') || `ملف قضية ${row.case_id.slice(-6)}`}
                </option>
              ))}
            </select>
            <span className="text-xs text-slate-400">
              {caseStorageStatus === 'cloud' ? 'محفوظ سحابيًا' : caseStorageStatus === 'local' ? 'مسودة غير محفوظة — احفظ من التفنيد' : caseStorageStatus === 'loading' ? 'جارٍ تحميل الملفات…' : 'تعذر تحميل التخزين'}
            </span>
            <span className="w-full text-[11px] text-slate-400">أنشئ أو اختر ملف القضية أولاً. تتجمع مواد القضية ونتائج العمل من واجهاتها، ويكون الحفظ الدائم لملف القضية ومستنداته ونتائجه من واجهة التفنيد فقط.</span>
          </div>
          {selectedLegalCase && (
            <div className="mt-2 text-xs">
              <label className="mb-1 block font-bold text-amber-300" htmlFor="amin-case-title">اسم القضية الذي يظهر في قائمة الملفات</label>
              <input
                id="amin-case-title"
                type="text"
                value={draftingData.caseTitle ?? selectedLegalCase.case_data.caseTitle ?? ''}
                onChange={(event) => {
                  const caseTitle = event.target.value;
                  setDraftingData((previous) => {
                    const context = previous.caseContext;
                    if (!context || context.caseId !== selectedLegalCase.case_id) return previous;
                    return { ...previous, caseTitle, caseContext: { ...context, caseTitle, updatedAt: new Date().toISOString() } };
                  });
                }}
                placeholder="قضية جديدة — اكتب اسم القضية أو اتركه فارغًا"
                className="w-full rounded-lg border border-amber-500/30 bg-slate-900 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
              />
            </div>
          )}
          {Boolean(activeCaseId) && viewedCaseId === activeCaseId && selectedLegalCase && (
            <div className="mt-2 rounded-xl border border-amber-500/30 bg-slate-950/60 p-3">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-amber-300">نص القضية المحفوظ</span>
                <span className="text-[10px] text-slate-400">{casePreviewMaterial?.title || 'النص الأصلي المحفوظ'}</span>
              </div>
              <div className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-black/20 p-3 text-xs leading-6 text-slate-200">
                {casePreviewMaterial?.content || 'لا يوجد نص مستند محفوظ ضمن هذا الملف بعد. يمكنك تسمية القضية من حقل عنوان الملف في شاشة الصياغة القانونية.'}
              </div>
            </div>
          )}
        </div>
        {Boolean(activeCaseId) && viewedCaseId === activeCaseId && selectedLegalCase && (selectedLegalCase.case_data.materials || []).length > 1 && (
          <div className="mt-2 rounded-xl border border-white/10 bg-slate-950/60 p-3">
            <div className="mb-2 text-xs font-bold text-slate-300">باقي مستندات ومواد القضية</div>
            {(selectedLegalCase.case_data.materials || []).map((material) => (
              <details key={material.id} className="mb-2 rounded-lg border border-white/10 bg-black/20 p-2">
                <summary className="cursor-pointer text-xs font-bold text-slate-100">{material.title}</summary>
                <div className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded bg-black/20 p-3 text-xs leading-6 text-slate-200">{material.content}</div>
              </details>
            ))}
          </div>
        )}
        {Boolean(activeCaseId) && viewedCaseId === activeCaseId && selectedLegalCase && (
          <div className="mt-3 space-y-2 rounded-xl border border-emerald-500/25 bg-slate-950/60 p-3">
            <div className="text-sm font-bold text-emerald-300">النتائج المحفوظة لهذه القضية ({selectedLegalCase.case_data.results?.length || 0})</div>
            {!(selectedLegalCase.case_data.results || []).length && <p className="text-xs text-slate-400">لم تُحفظ نتائج لهذه القضية بعد. شغّل العملية بعد اختيار هذا الملف.</p>}
            {(selectedLegalCase.case_data.results || []).map((result) => (
              <details key={result.id} className="rounded-lg border border-white/10 bg-black/20 p-2">
                <summary className="cursor-pointer text-xs font-bold text-slate-100">
                  {result.title} — {new Date(result.updatedAt || result.createdAt).toLocaleString('ar-EG')}
                </summary>
                <div className="mt-2 max-h-80 overflow-y-auto whitespace-pre-wrap break-words rounded bg-black/20 p-3 text-xs leading-6 text-slate-200">{result.content}</div>
                {result.sourceText && <details className="mt-2 rounded border border-white/10 p-2"><summary className="cursor-pointer text-xs font-bold text-amber-200">المدخلات والمستندات المستخدمة في هذه العملية</summary><div className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-6 text-slate-300">{result.sourceText}</div></details>}
              </details>
            ))}
          </div>
        )}

      {/* Main Tab Content - Kept mounted in DOM to prevent losing state when navigating */}
      <main className="flex-1 py-3 sm:py-5">
        {activeTab === 'deconstruct' && (
          <div className="mx-auto mb-4 flex max-w-7xl flex-wrap items-center gap-2 px-3 sm:px-6 lg:px-8">
            <span className="text-sm font-bold text-slate-300">نوع المهمة:</span>
            <button type="button" onClick={() => setAiWorkMode('deconstruct')} aria-pressed={aiWorkMode === 'deconstruct'} className={`rounded-xl border px-4 py-2 text-sm font-bold transition-colors ${aiWorkMode === 'deconstruct' ? 'border-amber-400 bg-amber-600 text-white' : 'border-slate-600 bg-slate-900 text-slate-300'}`}>التفنيد</button>
            <button type="button" onClick={() => setAiWorkMode('reply')} aria-pressed={aiWorkMode === 'reply'} className={`rounded-xl border px-4 py-2 text-sm font-bold transition-colors ${aiWorkMode === 'reply' ? 'border-amber-400 bg-amber-600 text-white' : 'border-slate-600 bg-slate-900 text-slate-300'}`}>الرد على المستندات</button>
            <button type="button" onClick={() => setAiWorkMode('drafting')} aria-pressed={aiWorkMode === 'drafting'} className={`rounded-xl border px-4 py-2 text-sm font-bold transition-colors ${aiWorkMode === 'drafting' ? 'border-amber-400 bg-amber-600 text-white' : 'border-slate-600 bg-slate-900 text-slate-300'}`}>الصياغة القانونية</button>
          </div>
        )}
        {(
          <>
            <div style={{ display: activeTab === 'deconstruct' && (aiWorkMode === 'deconstruct' || aiWorkMode === 'reply') ? 'block' : 'none' }}>
              <DeconstructView
                key={aiWorkMode}
                userId={userId}
                taskMode={aiWorkMode === 'reply' ? 'reply' : 'deconstruct'}
                caseContext={draftingData.caseContext}
                caseSelectionRevision={caseSelectionRevision}
                onSwitchTab={handleTabChange}
                onTransferToDrafting={handleTransferFromDeconstruct}
                onSaveCaseResult={saveCaseResult}
                onSaveCaseMaterial={saveCaseMaterial}
                onSaveCase={() => void handleSaveCurrentCase()}
                onClearCaseSelection={handleClearCaseSelection}
              />
            </div>

            <div style={{ display: activeTab === 'deconstruct' && aiWorkMode === 'drafting' ? 'block' : 'none' }}>
              <DraftingView
                officeName={userName}
                initialFormData={draftingData}
                userId={userId}
                onCaseContextChange={(context) => setDraftingData((prev) => ({ ...prev, caseContext: context }))}
                onSaveCaseResult={saveCaseResult}
                caseSelectionRevision={caseSelectionRevision}
                    onSwitchTab={handleTabChange}
                onOpenInEditor={handleOpenDraftInEditor}
              />
            </div><div style={{ display: activeTab === 'editor' ? 'block' : 'none' }}>
              <SmartDocumentEditor
                officeName={userName}
                userId={userId}
                theme={theme}
                initialDocument={editorInitialDocument}
                onOpenDrafting={() => handleTabChange('draft')}
                onOpenVault={() => handleTabChange('vault')}
              />
            </div>

            <div style={{ display: activeTab === 'defenses' ? 'block' : 'none' }}>
              <DefensesCodexView onInsertDefense={handleInsertDefenseFromCodex} />
            </div>

            <div style={{ display: activeTab === 'vault' ? 'block' : 'none' }}>
              <LegalVaultView
                userId={userId}
                onUseModelInDrafting={handleUseModelInDrafting}
                onSwitchTab={handleTabChange}
                onModelsCountChanged={(count) => setVaultModelsCount(count)}
              />
            </div>

            <div style={{ display: activeTab === 'community' ? 'block' : 'none' }}>
              <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8">
                <CommunityWallView theme={theme} />
              </div>
            </div>

            <div style={{ display: activeTab === 'claude-review' ? 'block' : 'none' }}>
              <ClaudeLegalReviewView
                userId={userId}
                caseContext={draftingData.caseContext}
              />
            </div>
          </>
        )}
      </main>

      {/* Legal Disclaimer & Footer */}
      <footer
        className={`no-print mt-10 sm:mt-12 border-t-2 border-[#b45309] py-6 sm:py-8 text-xs transition-colors ${
          theme === 'warm-light'
            ? 'bg-white text-slate-800 shadow-md border-t-amber-600/40'
            : 'bg-[#0f172a] text-slate-300'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-4">
          <div
            className={`border-2 rounded-2xl p-4 text-center shadow-md ${
              theme === 'warm-light'
                ? 'bg-amber-50/90 border-amber-300 text-amber-950'
                : 'bg-amber-950/40 border-amber-500/60 text-amber-100'
            }`}
          >
            <div className="flex items-center justify-center gap-2 text-amber-600 font-bold text-sm sm:text-base mb-1">
              <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0" />
              <span>إخلاء مسؤولية قانوني مهني:</span>
            </div>
            <p
              className={`text-xs sm:text-sm font-semibold max-w-4xl mx-auto leading-relaxed ${
                theme === 'warm-light' ? 'text-amber-900' : 'text-amber-100/90'
              }`}
            >
              "المساعد القضائي أداة تقنية مساندة للسادة المحامين، وتخضع المخرجات دائماً للمراجعة المهنية للمحامي."
            </p>
          </div>

          <div className="flex flex-col md:flex-row items-center justify-between gap-4 pt-2">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-lg bg-[#b45309]/20 border border-[#b45309] flex items-center justify-center text-amber-600 flex-shrink-0">
                <Scale className="w-5 h-5" />
              </div>
              <div>
                <p className={`font-bold text-sm ${theme === 'warm-light' ? 'text-slate-900' : 'text-white'}`}>
                  منظومة أمين القضائية الذكية
                </p>
                <p className={`text-[11px] ${theme === 'warm-light' ? 'text-slate-600' : 'text-slate-400'}`}>
                  إصدار عام 2026 - مساند للمحاكم المصرية
                </p>
              </div>
            </div>

            <div
              className={`flex items-center gap-4 flex-wrap justify-center sm:justify-start ${
                theme === 'warm-light' ? 'text-slate-600' : 'text-slate-400'
              }`}
            >
              <button
                onClick={() => setActiveTab('vault')}
                className="text-amber-600 hover:text-amber-700 font-bold flex items-center gap-1 cursor-pointer"
              >
                <FolderArchive className="w-3.5 h-3.5" />
                <span>الخزينة</span>
              </button>
              <span>•</span>
              <button
                onClick={() => setActiveTab('community')}
                className="text-amber-600 hover:text-amber-700 font-bold flex items-center gap-1 cursor-pointer"
              >
                <Megaphone className="w-3.5 h-3.5" />
                <span>المجتمع</span>
              </button>
              <span>•</span>
              <span className="flex items-center gap-1 text-emerald-700 font-semibold">
                <Shield className="w-3.5 h-3.5 text-emerald-600" />
                بيانات مشفرة
              </span>
              <span>•</span>
              <button
                onClick={() => setIsAdminOpen(true)}
                aria-label="لوحة تحكم الإدارة"
                className="w-6 h-6 p-0 m-0 opacity-0 cursor-pointer"
              />
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
};
