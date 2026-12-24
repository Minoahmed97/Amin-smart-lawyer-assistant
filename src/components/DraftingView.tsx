import React, { useState, useEffect, useRef } from 'react';
import { DraftingFormData, LegalCaseResult, LawModelItem } from '../types.ts';
import { FileUploadZone } from './FileUploadZone.tsx';
import { VoiceDictateButton } from './VoiceDictateButton.tsx';
import {
  refineDraftText,
  draftCounterBrief,
  resumeDraftCounterBrief,
  getDraftCaseFingerprint,
  getSavedDraftJobReference,
  clearSavedDraftJobReference,
} from '../services/aiService.ts';
import { getAllLawModels, type LawVaultReferenceRecommendation } from '../utils/legalVaultService.ts';
import {
  FileText,
  Sparkles,
  Copy,
  Check,
  Printer,
  Scale,
  Loader2,
  ShieldCheck,
  FileCheck2,
  Eye,
  Edit3,
  ZoomIn,
  ZoomOut,
  Type,
  FolderArchive,
  Download,
  RotateCcw,
  Share2,
  AlertTriangle,
  RefreshCw,
} from 'lucide-react';
import { copyTextSafely, shareLegalDoc } from '../utils/clipboardHelper.ts';
import { exportLegalDocToWord } from '../utils/exportHelper.ts';
import { getLegalDocTemplates, LegalDocTemplate } from '../utils/legalTemplateService.ts';
import { downloadLegalVaultOriginalFileBlob, getLegalVaultOriginalFiles, type LegalVaultOriginalFile } from '../utils/legalVaultOriginalFiles.ts';
import { persistentStorage } from '../utils/persistentStorage.ts';
import { getDraftResult, setDraftResult, removeDraftResult } from '../utils/draftResultStorage.ts';
import { AppliedRulesAuditBadge } from './AppliedRulesAuditBadge.tsx';
import { LegalFollowupChat } from './LegalFollowupChat.tsx';
import { LegalFactsCompletenessReview } from './LegalFactsCompletenessReview.tsx';
import { LegalStatuteVerificationReport, splitStatuteVerificationReport } from './LegalStatuteVerificationReport.tsx';
import { combineLegalStrategyOutput, splitLegalStrategyOutput } from '../utils/legalStrategyOutput.ts';

const sanitizeDraftJobUserId = (value: string | null | undefined): string =>
  String(value || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');

interface DraftingViewProps {
  initialFormData?: Partial<DraftingFormData>;
  officeName?: string;
  userId: string;
  onSwitchTab?: (tab: 'draft' | 'deconstruct' | 'qualify' | 'editor' | 'defenses' | 'vault' | 'community') => void;
  onOpenInEditor?: (content: string, title?: string) => void;
  onCaseContextChange?: (context: DraftingFormData['caseContext']) => void;
  onSaveCaseResult?: (result: LegalCaseResult) => void;
  caseSelectionRevision?: number;
}

export const DraftingView: React.FC<DraftingViewProps> = ({
  initialFormData,
  officeName,
  userId,
  onSwitchTab,
  onOpenInEditor,
  onCaseContextChange,
  onSaveCaseResult,
  caseSelectionRevision = 0,
}) => {
  const [formData, setFormData] = useState<DraftingFormData>(() => {
    const saved = persistentStorage.getJSON<DraftingFormData>('amin_judicial_draft_form');
    if (saved) {
      const restored = { ...saved };
      // Keep the lawyer's unfinished form values across navigation/reload.
      // Detach the previously active case context on startup so its case record
      // is not silently treated as the currently selected case. An explicit
      // case selection below will hydrate the matching case data.
      if (restored.caseContext && !initialFormData?.caseContext) {
        restored.caseContext = undefined;
      }
      const restoredWorkType = String(restored.judicialWorkType || '').trim();
      const restoredCustomWorkType = String(restored.customJudicialWorkType || '').trim();
      const restoredBriefType = String(restored.briefType || '').trim();
      // Older saved forms may contain a generic defense-memo value without an
      // actual selected task. Do not let that stale value silently force every
      // new drafting request to become a defense memo.
      if (!restoredWorkType && /^(مذكرة بدفاع|مذكرة دفاع)$/.test(restoredBriefType)) {
        restored.briefType = '';
      }
      if (restoredWorkType === '__custom__') {
        restored.briefType = restoredCustomWorkType;
      }
      return {
        ...restored,
        ...(initialFormData && Object.keys(initialFormData).length > 0 ? initialFormData : {}),
      };
    }
    return {
      caseTitle: initialFormData?.caseTitle || '',
      courtType: initialFormData?.courtType || '',
      circuit: initialFormData?.circuit || '',
      briefType: initialFormData?.briefType || '',
      judicialWorkType: initialFormData?.judicialWorkType || '',
      customJudicialWorkType: initialFormData?.customJudicialWorkType || '',
      clientRole: initialFormData?.clientRole || 'مدعى عليه',
      clientName: initialFormData?.clientName || '',
      opponentName: initialFormData?.opponentName || '',
      caseNumber: initialFormData?.caseNumber || '',
      sessionDate: initialFormData?.sessionDate || '',
      facts: initialFormData?.facts || '',
      defenses: initialFormData?.defenses || '',
      requests: initialFormData?.requests || '',
      customInstructions: initialFormData?.customInstructions || '',
      caseAnalysisContext: initialFormData?.caseAnalysisContext || '',
      executionMode: initialFormData?.executionMode,
      executionReport: initialFormData?.executionReport || '',
      sourceDocumentType: initialFormData?.sourceDocumentType || '',
      mandatoryRequests: initialFormData?.mandatoryRequests || '',
      caseContext: initialFormData?.caseContext,
    };
  });

  // Keep each saved result tied to the exact active case/input snapshot.
  const draftCaseFingerprint = getDraftCaseFingerprint(formData);
  const draftResultStorageKey = `amin_judicial_draft_result_user_${sanitizeDraftJobUserId(userId)}_${draftCaseFingerprint}`;
  const persistDraftResult = (value: string) => {
    persistentStorage.setItem(draftResultStorageKey, value || '');
  };
  const clearPersistedDraftResult = () => {
    persistentStorage.removeItem(draftResultStorageKey);
    void removeDraftResult(userId, draftCaseFingerprint).catch((error) => {
      console.warn('Durable draft result cleanup failed:', error);
    });
  };

  const [uploadedDocName, setUploadedDocName] = useState<string>(() => {
    return persistentStorage.getItem('amin_judicial_draft_docname', '');
  });
  const [isUploadingDoc, setIsUploadingDoc] = useState<boolean>(false);
  const factsTextAreaRef = useRef<HTMLTextAreaElement | null>(null);
  const extractedDocumentBatchRef = useRef(false);
  const [documentTextInserted, setDocumentTextInserted] = useState(false);
  const [generatedBrief, setGeneratedBrief] = useState<string>(() => persistentStorage.getItem(draftResultStorageKey, ''));
  const [generatedBriefFingerprint, setGeneratedBriefFingerprint] = useState(draftCaseFingerprint);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [generationStage, setGenerationStage] = useState<'drafting' | 'reviewing'>('drafting');
  const [isRefining, setIsRefining] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);
  const [refineNote, setRefineNote] = useState<string>('');
  const [fontSizePt, setFontSizePt] = useState<number>(18);
  const [fontFamily, setFontFamily] = useState<'traditional' | 'amiri'>('traditional');
  const [isLiveEditing, setIsLiveEditing] = useState<boolean>(false);
  const [vaultModels, setVaultModels] = useState<ReturnType<typeof getAllLawModels>>([]);
  const [selectedVaultModelId, setSelectedVaultModelId] = useState<string>(() => persistentStorage.getItem(`amin_drafting_vault_model_${sanitizeDraftJobUserId(userId)}`, ''));
  const [activeDraftVaultModelId, setActiveDraftVaultModelId] = useState<string>('');
  const [originalVaultFiles, setOriginalVaultFiles] = useState<LegalVaultOriginalFile[]>([]);
  const [vaultModelsCount, setVaultModelsCount] = useState<number>(0);
  const [pendingVaultReference, setPendingVaultReference] = useState<LawVaultReferenceRecommendation | null>(null);
  const [pendingTemplateApproval, setPendingTemplateApproval] = useState<{ modelId: string; model: LawModelItem; mode: 'full' | 'closest'; additions: Array<{ after: string; text: string; reason?: string }> } | null>(null);
  const [vaultReferenceMode, setVaultReferenceMode] = useState<'full' | 'closest'>('full');

  const [wordTemplates, setWordTemplates] = useState<LegalDocTemplate[]>([]);
  const [templateMode, setTemplateMode] = useState<'auto' | 'manual'>('auto');
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const resultCaseIdRef = useRef<string | null>(null);
  const caseResultIdRef = useRef<string | null>(null);
  const resultOperationRef = useRef(0);
  const draftRestoreRef = useRef(0);
  const clearPersistenceRef = useRef(false);

  const activeDraftVaultModel = vaultModels.find((model) => model.id === (activeDraftVaultModelId || selectedVaultModelId)) || null;
  const activeDraftOriginalMatches = activeDraftVaultModel
    ? originalVaultFiles.filter((file) => file.fileName === (activeDraftVaultModel.originalFileName || activeDraftVaultModel.fileName))
    : [];
  const activeDraftOriginalFileId = activeDraftVaultModel?.originalFileId || (activeDraftOriginalMatches.length === 1 ? activeDraftOriginalMatches[0].id : '');
  const activeDraftHasOriginalWord = Boolean(activeDraftVaultModel && /\.docx$/i.test(String(activeDraftVaultModel.originalFileName || activeDraftVaultModel.fileName || '')) && activeDraftOriginalFileId);
  const statuteVerification = splitStatuteVerificationReport(generatedBrief);
  const legalStrategyOutput = splitLegalStrategyOutput(statuteVerification.document);
  const legalStrategyRecommendation = legalStrategyOutput.strategy;
  const generatedDocument = legalStrategyOutput.document;

  useEffect(() => {
    const caseId = formData.caseContext?.caseId;
    if (!caseId || resultCaseIdRef.current !== caseId || !generatedBrief.trim()) return;
    onSaveCaseResult?.({
      id: caseResultIdRef.current || `result-${caseId}-drafting`,
      kind: 'drafting',
      title: `الصياغة القانونية — ${formData.judicialWorkType || formData.briefType || 'مستند قضائي'}`,
      content: generatedBrief,
      sourceText: [formData.facts, formData.defenses, formData.requests].filter(Boolean).join('\n\n'),
      sourceContext: caseId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }, [generatedBrief, formData.caseContext?.caseId, formData.judicialWorkType, formData.briefType, onSaveCaseResult]);



  // General task types only. The AI decides which vault references are useful;
  // the user is not asked to choose an internal template/subtype.
  const judicialWorkCategories = [
    {
      categoryId: 'general',
      categoryTitle: 'الأعمال القانونية والقضائية',
      options: [
        { id: 'صحيفة دعوى', label: 'صحيفة افتتاح دعوى', roleHint: 'مدعٍ' },
        { id: 'صحيفة دعوى مدنية', label: 'صحيفة دعوى مدنية', roleHint: 'مدعٍ' },
        { id: 'صحيفة دعوى تجارية', label: 'صحيفة دعوى تجارية', roleHint: 'مدعٍ' },
        { id: 'صحيفة دعوى تعويض', label: 'صحيفة دعوى تعويض', roleHint: 'مدعٍ' },
        { id: 'صحيفة دعوى صحة توقيع', label: 'صحيفة دعوى صحة توقيع', roleHint: 'مدعٍ' },
        { id: 'صحيفة دعوى صحة ونفاذ', label: 'صحيفة دعوى صحة ونفاذ', roleHint: 'مدعٍ' },
        { id: 'صحيفة دعوى مستعجلة', label: 'صحيفة دعوى مستعجلة أو وقتية', roleHint: 'مدعٍ' },
        { id: 'طلب عارض أو طلبات إضافية', label: 'طلب عارض / تعديل طلبات', roleHint: '' },
        { id: 'طلب تدخل أو إدخال خصم', label: 'طلب تدخل أو إدخال خصم', roleHint: '' },
        { id: 'مذكرة بدفاع', label: 'مذكرة بدفاع', roleHint: '' },
        { id: 'مذكرة رد وتعقيب', label: 'مذكرة رد وتعقيب', roleHint: '' },
        { id: 'مذكرة ختامية', label: 'مذكرة ختامية', roleHint: '' },
        { id: 'مذكرة شارحة', label: 'مذكرة شارحة', roleHint: '' },
        { id: 'مذكرة تكميلية', label: 'مذكرة تكميلية', roleHint: '' },
        { id: 'حافظة مستندات', label: 'حافظة مستندات وفهرس مستندات', roleHint: '' },
        { id: 'تعقيب على تقرير خبير', label: 'تعقيب على تقرير خبير', roleHint: '' },
        { id: 'طلب ندب خبير أو مناقشة خبير', label: 'طلب ندب خبير / مناقشة خبير', roleHint: '' },
        { id: 'صحيفة استئناف', label: 'صحيفة استئناف', roleHint: 'مستأنف' },
        { id: 'أسباب استئناف', label: 'أسباب استئناف', roleHint: 'مستأنف' },
        { id: 'مذكرة بدفاع في الاستئناف', label: 'مذكرة بدفاع أمام محكمة الاستئناف', roleHint: '' },
        { id: 'رد على استئناف', label: 'رد على استئناف / استئناف فرعي', roleHint: '' },
        { id: 'صحيفة طعن بالنقض', label: 'صحيفة طعن بالنقض', roleHint: 'طاعن' },
        { id: 'أسباب الطعن بالنقض', label: 'مذكرة بأسباب الطعن بالنقض', roleHint: 'طاعن' },
        { id: 'التماس إعادة النظر', label: 'التماس إعادة النظر', roleHint: 'ملتمس' },
        { id: 'معارضة في حكم', label: 'معارضة في حكم', roleHint: 'معارض' },
        { id: 'إشكال في التنفيذ', label: 'إشكال في التنفيذ', roleHint: 'مستشكل' },
        { id: 'منازعة تنفيذ', label: 'منازعة تنفيذ موضوعية أو وقتية', roleHint: '' },
        { id: 'طلب وقف تنفيذ', label: 'طلب وقف تنفيذ', roleHint: 'طالب' },
        { id: 'صحيفة دعوى إلغاء قرار إداري', label: 'دعوى إلغاء قرار إداري أمام مجلس الدولة', roleHint: 'مدعٍ' },
        { id: 'طلب وقف تنفيذ قرار إداري', label: 'طلب وقف تنفيذ قرار إداري', roleHint: 'طالب' },
        { id: 'دعوى تعويض أمام مجلس الدولة', label: 'دعوى تعويض إدارية', roleHint: 'مدعٍ' },
        { id: 'دعوى أو طعن تأديبي', label: 'دعوى / طعن تأديبي', roleHint: '' },
        { id: 'مذكرة أمام هيئة مفوضي الدولة', label: 'مذكرة أمام هيئة مفوضي الدولة', roleHint: '' },
        { id: 'حافظة مستندات أمام مجلس الدولة', label: 'حافظة مستندات أمام مجلس الدولة', roleHint: '' },
        { id: 'مذكرة أمام المحكمة الإدارية العليا', label: 'مذكرة أمام المحكمة الإدارية العليا', roleHint: '' },
        { id: 'صحيفة جنحة مباشرة', label: 'صحيفة جنحة مباشرة', roleHint: 'مدعٍ بالحق المدني' },
        { id: 'مذكرة دفاع جنائي', label: 'مذكرة دفاع جنائي', roleHint: 'متهم' },
        { id: 'معارضة جنائية', label: 'معارضة جنائية', roleHint: 'معارض' },
        { id: 'استئناف جنائي', label: 'استئناف جنائي', roleHint: 'مستأنف' },
        { id: 'مرافعة شفوية جنائية', label: 'مرافعة شفوية جنائية', roleHint: 'متهم / مستأنف' },
        { id: 'مرافعة شفوية مدنية', label: 'مرافعة شفوية مدنية', roleHint: '' },
        { id: 'مرافعة شفوية إدارية أمام مجلس الدولة', label: 'مرافعة شفوية أمام مجلس الدولة', roleHint: '' },
        { id: 'حافظة مستندات استئناف', label: 'حافظة مستندات في الاستئناف', roleHint: '' },
        { id: 'حافظة مستندات طعن بالنقض', label: 'حافظة مستندات في الطعن بالنقض', roleHint: '' },
        { id: 'طلب إخلاء سبيل', label: 'طلب إخلاء سبيل / استبدال تدبير', roleHint: '' },
        { id: 'إنذار رسمي على يد محضر', label: 'إنذار رسمي على يد محضر', roleHint: 'منذر' },
        { id: 'إعادة إعلان', label: 'إعادة إعلان', roleHint: '' },
        { id: 'إعلان صحيفة دعوى أو حكم', label: 'إعلان صحيفة دعوى / حكم / قرار', roleHint: '' },
        { id: 'تظلم من قرار إداري', label: 'تظلم من قرار إداري', roleHint: 'متظلم' },
        { id: 'طلب تجديد من الشطب أو السير في الدعوى', label: 'طلب تجديد من الشطب / السير في الدعوى', roleHint: '' },
        { id: 'طلب استخراج صورة رسمية أو شهادة', label: 'طلب صورة رسمية / شهادة / إفادة', roleHint: 'طالب' },
        { id: 'محضر إثبات حالة أو إخطار قانوني', label: 'محضر إثبات حالة / إخطار قانوني', roleHint: '' },
        { id: 'عقد بيع', label: 'صياغة عقد بيع', roleHint: '' },
        { id: 'عقد إيجار', label: 'صياغة عقد إيجار', roleHint: '' },
        { id: 'عقد مقاولة أو توريد', label: 'عقد مقاولة / توريد', roleHint: '' },
        { id: 'عقد شراكة أو اتفاق خدمات', label: 'عقد شراكة / اتفاق خدمات', roleHint: '' },
        { id: 'مخالصة أو إقرار أو اتفاق تسوية', label: 'مخالصة / إقرار / اتفاق تسوية', roleHint: '' },
        { id: 'مراجعة أو تعديل عقد', label: 'مراجعة / تعديل / إعادة صياغة عقد', roleHint: '' },
        { id: 'استشارة أو رأي قانوني مكتوب', label: 'استشارة / رأي قانوني مكتوب', roleHint: '' },
        { id: 'دعوى فسخ أو بطلان عقد', label: 'دعوى فسخ / بطلان عقد', roleHint: 'مدعٍ' },
        { id: 'دعوى إلزام بتنفيذ التزام أو تسليم', label: 'دعوى إلزام بتنفيذ التزام / تسليم', roleHint: 'مدعٍ' },
        { id: 'دعوى مطالبة مالية أو مديونية', label: 'دعوى مطالبة مالية / مديونية', roleHint: 'مدعٍ' },
        { id: 'دعوى طرد أو إخلاء أو تسليم عين', label: 'دعوى طرد / إخلاء / تسليم عين', roleHint: 'مدعٍ' },
        { id: 'دعوى ريع أو مقابل انتفاع', label: 'دعوى ريع / مقابل انتفاع', roleHint: 'مدعٍ' },
        { id: 'دعوى تثبيت ملكية أو فرز وتجنيب', label: 'دعوى تثبيت ملكية / فرز وتجنيب', roleHint: 'مدعٍ' },
        { id: 'دعوى قسمة تركة أو ميراث', label: 'دعوى قسمة تركة / ميراث', roleHint: 'مدعٍ' },
        { id: 'دعوى إيجارات أو أجرة', label: 'دعوى إيجارات / أجرة / امتداد عقد', roleHint: '' },
        { id: 'دعوى نفقة أو زيادة أو تخفيض نفقة', label: 'دعوى نفقة / زيادة أو تخفيض نفقة', roleHint: 'طالب' },
        { id: 'دعوى طلاق أو خلع أو إثبات زواج', label: 'دعوى طلاق / خلع / إثبات زواج', roleHint: 'مدعٍ' },
        { id: 'دعوى حضانة أو رؤية أو ضم صغير', label: 'دعوى حضانة / رؤية / ضم صغير', roleHint: 'طالب' },
        { id: 'دعوى إثبات نسب أو إنكار نسب', label: 'دعوى إثبات نسب / إنكار نسب', roleHint: '' },
        { id: 'دعوى عمالية أو مستحقات عامل', label: 'دعوى عمالية / مستحقات وأجور', roleHint: 'مدعٍ' },
        { id: 'دعوى فصل تعسفي أو تعويض عمالي', label: 'دعوى فصل تعسفي / تعويض عمالي', roleHint: 'مدعٍ' },
        { id: 'دعوى تأمينات أو معاشات', label: 'دعوى تأمينات اجتماعية / معاشات', roleHint: 'مدعٍ' },
        { id: 'دعوى تجارية أو مطالبة بقيمة شيك', label: 'دعوى تجارية / مطالبة بقيمة شيك', roleHint: 'مدعٍ' },
        { id: 'دعوى إفلاس أو إعادة هيكلة', label: 'دعوى إفلاس / إعادة هيكلة', roleHint: '' },
        { id: 'دعوى مسؤولية أو تعويض مدني', label: 'دعوى مسؤولية مدنية / تعويض', roleHint: 'مدعٍ' },
        { id: 'تظلم أو طعن على قرار إداري وظيفي', label: 'تظلم / طعن على قرار وظيفي (تعيين أو ترقية أو نقل أو جزاء)', roleHint: 'متظلم' },
        { id: 'دعوى تسوية أو مستحقات وظيفية', label: 'دعوى تسوية / مستحقات وظيفية', roleHint: 'مدعٍ' },
        { id: 'دعوى عقد إداري أو مستحقات تعاقدية', label: 'دعوى عقد إداري / مستحقات تعاقدية', roleHint: 'مدعٍ' },
        { id: 'مذكرة أو تقرير أمام هيئة مفوضي الدولة', label: 'مذكرة / تقرير أمام هيئة مفوضي الدولة', roleHint: '' },
        { id: 'بلاغ أو شكوى للنيابة العامة', label: 'بلاغ / شكوى للنيابة العامة', roleHint: 'مبلغ' },
        { id: 'مذكرة دفاع أو طلب في تحقيق جنائي', label: 'مذكرة دفاع / طلب أثناء التحقيق الجنائي', roleHint: 'متهم' },
        { id: 'تظلم من أمر أو قرار جنائي', label: 'تظلم من أمر / قرار جنائي', roleHint: 'متظلم' },
        { id: 'طلب تنفيذ حكم أو سند تنفيذي', label: 'طلب تنفيذ حكم / سند تنفيذي', roleHint: 'طالب التنفيذ' },
        { id: 'طلب حجز أو بيع أو توزيع حصيلة تنفيذ', label: 'طلب حجز / بيع / توزيع حصيلة تنفيذ', roleHint: 'طالب التنفيذ' },
        { id: 'طلب إيداع أو صرف أو تسليم أمانة', label: 'طلب إيداع / صرف / تسليم أمانة', roleHint: 'طالب' },
        { id: 'طلب تمكين أو تسليم أو حيازة', label: 'طلب تمكين / تسليم / حيازة', roleHint: 'طالب' },
        { id: 'عقد وكالة أو اتفاق تمثيل قانوني', label: 'عقد وكالة / اتفاق تمثيل قانوني', roleHint: '' },
        { id: 'عقد عمل أو اتفاق إنهاء خدمة', label: 'عقد عمل / اتفاق إنهاء خدمة', roleHint: '' },
        { id: 'عقد تأسيس أو تعديل شركة', label: 'عقد تأسيس / تعديل شركة', roleHint: '' },
        { id: 'اتفاق صلح أو تسوية نزاع', label: 'اتفاق صلح / تسوية نزاع', roleHint: '' },
        { id: 'إقرار أو تعهد أو تفويض', label: 'إقرار / تعهد / تفويض', roleHint: '' },
        { id: 'مراجعة قانونية أو تدقيق مستند', label: 'مراجعة قانونية / تدقيق مستند أو محرر', roleHint: '' },
        { id: 'رد أو مذكرة بشأن مستند مقدم', label: 'رد / مذكرة بشأن مستند مقدم', roleHint: '' },
        { id: '__custom__', label: 'عمل قانوني أو قضائي آخر (اكتب اسمه)', roleHint: '' },
      ],
    },
  ];

  useEffect(() => {
    const models = getAllLawModels(userId);
    setVaultModels(models);
    setVaultModelsCount(models.length);
    const savedModelId = persistentStorage.getItem(`amin_drafting_vault_model_${sanitizeDraftJobUserId(userId)}`, '');
    setSelectedVaultModelId(models.some((model) => model.id === savedModelId) ? savedModelId : '');
    void getLegalDocTemplates(userId).then(setWordTemplates).catch((error) => console.warn('Could not load Word templates:', error));
    void getLegalVaultOriginalFiles(userId).then(setOriginalVaultFiles).catch((error) => console.warn('Could not load original lawyer Word files:', error));
  }, [userId]);

  useEffect(() => {
    const refreshVault = () => {
      const models = getAllLawModels(userId);
      setVaultModels(models);
      setVaultModelsCount(models.length);
      void getLegalVaultOriginalFiles(userId).then(setOriginalVaultFiles).catch((error) => console.warn('Could not refresh original lawyer Word files:', error));
    };
    window.addEventListener('judicial_legal_vault_updated', refreshVault);
    return () => window.removeEventListener('judicial_legal_vault_updated', refreshVault);
  }, [userId]);

  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('amin_judicial_draft_form'); else persistentStorage.setJSON('amin_judicial_draft_form', formData);
  }, [formData]);

  useEffect(() => {
    // Never let the previous case's render write into the newly selected case.
    if (generatedBriefFingerprint !== draftCaseFingerprint) return;
    if (clearPersistenceRef.current) clearPersistedDraftResult();
    else if (generatedBrief.trim()) {
      persistDraftResult(generatedBrief);
      void setDraftResult(userId, draftCaseFingerprint, generatedBrief).catch((error) => {
        console.warn('Durable draft result save failed:', error);
      });
    }
    // Empty transient renders must not overwrite a durable completed result.
  }, [generatedBrief, generatedBriefFingerprint, draftCaseFingerprint, draftResultStorageKey]);

  useEffect(() => {
    if (clearPersistenceRef.current) persistentStorage.removeItem('amin_judicial_draft_docname'); else persistentStorage.setItem('amin_judicial_draft_docname', uploadedDocName || '');
  }, [uploadedDocName]);

  useEffect(() => {
    if (initialFormData && Object.keys(initialFormData).length > 0) {
      setFormData((prev) => ({
        ...prev,
        ...initialFormData,
      }));
    }
  }, [initialFormData]);

  // Preserve source documents as immutable case materials. The lawyer's
  // editable facts field is stored separately so editing it never overwrites
  // the original opponent pleading or previously captured case facts.
  useEffect(() => {
    setFormData((prev) => {
      const current = prev.caseContext;
      if (!current) return prev;

      const existingMaterials = Array.isArray(current.materials) ? current.materials : [];
      const nextMaterials = [...existingMaterials];
      const factsText = String(prev.facts || '').trim();
      const snapshotId = `material-${current.caseId}-drafting-snapshot`;
      const snapshotIndex = nextMaterials.findIndex((item) => item.id === snapshotId);

      const matchingSourceMaterial = factsText
        ? existingMaterials.some((item) => item.content.trim() === factsText && item.kind !== 'drafting_snapshot')
        : false;

      if (factsText && !matchingSourceMaterial) {
        const snapshot = {
          id: snapshotId,
          kind: 'drafting_snapshot' as const,
          title: 'النص الحالي الذي يعمل عليه المحامي',
          content: factsText,
          sourceView: 'drafting' as const,
          capturedAt: new Date().toISOString(),
        };
        if (snapshotIndex >= 0) nextMaterials[snapshotIndex] = snapshot;
        else nextMaterials.push(snapshot);
      } else if (snapshotIndex >= 0) {
        // Remove an obsolete snapshot when the text is cleared or matches
        // an existing source document again.
        nextMaterials.splice(snapshotIndex, 1);
      }

      const nextContext = {
        ...current,
        court: prev.courtType?.trim() || current.court,
        circuit: prev.circuit?.trim() || current.circuit,
        caseNumber: prev.caseNumber?.trim() || current.caseNumber,
        clientName: prev.clientName?.trim() || current.clientName,
        clientRole: prev.clientRole?.trim() || current.clientRole,
        opponentName: prev.opponentName?.trim() || current.opponentName,
        selectedDocumentType: prev.judicialWorkType?.trim() || prev.briefType?.trim() || current.selectedDocumentType,
        sessionDate: prev.sessionDate?.trim() || current.sessionDate,
        defenses: prev.defenses?.trim() || current.defenses,
        requests: prev.requests?.trim() || current.requests,
        materials: nextMaterials,
      };

      if (JSON.stringify(nextContext) === JSON.stringify(current)) return prev;
      nextContext.updatedAt = new Date().toISOString();
      return { ...prev, caseContext: nextContext };
    });
  }, [formData.courtType, formData.circuit, formData.caseNumber, formData.clientName, formData.clientRole, formData.opponentName, formData.judicialWorkType, formData.briefType, formData.sessionDate, formData.defenses, formData.requests, formData.facts, formData.caseTitle, formData.caseContext]);

  useEffect(() => {
    if (formData.caseContext) onCaseContextChange?.(formData.caseContext);
  }, [formData.caseContext]);

  // An explicit case selection from the case-file picker replaces the active
  // drafting form. Ordinary parent re-renders never overwrite live edits.
  useEffect(() => {
    if (caseSelectionRevision <= 0 || !initialFormData?.caseContext) return;
    setFormData({
      caseTitle: initialFormData.caseTitle || '',
      courtType: initialFormData.courtType || '',
      circuit: initialFormData.circuit || '',
      briefType: initialFormData.briefType || '',
      judicialWorkType: initialFormData.judicialWorkType || '',
      customJudicialWorkType: initialFormData.customJudicialWorkType || '',
      clientRole: initialFormData.clientRole || '',
      clientName: initialFormData.clientName || '',
      opponentName: initialFormData.opponentName || '',
      caseNumber: initialFormData.caseNumber || '',
      sessionDate: initialFormData.sessionDate || '',
      facts: initialFormData.facts || '',
      defenses: initialFormData.defenses || '',
      requests: initialFormData.requests || '',
      customInstructions: initialFormData.customInstructions || '',
      caseAnalysisContext: initialFormData.caseAnalysisContext || '',
      executionMode: initialFormData.executionMode,
      executionReport: initialFormData.executionReport || '',
      sourceDocumentType: initialFormData.sourceDocumentType || '',
      mandatoryRequests: initialFormData.mandatoryRequests || '',
      caseContext: initialFormData.caseContext,
      exemplarBrief: initialFormData.exemplarBrief || '',
      useFewShot: initialFormData.useFewShot,
    });
    // The case-specific output is restored by the fingerprint effect below.
    // Switching cases must not delete another case's saved result.
  }, [caseSelectionRevision]);

  useEffect(() => { clearPersistenceRef.current = false; });

  const clearForm = () => {
    resultOperationRef.current += 1;
    draftRestoreRef.current += 1;
    setIsLoading(false);
    setIsRefining(false);
    setDraftError('');
    clearPersistenceRef.current = true;
    setFormData({
      caseTitle: '',
      courtType: '',
      circuit: '',
      briefType: '',
      judicialWorkType: '',
      customJudicialWorkType: '',
      clientRole: '',
      clientName: '',
      opponentName: '',
      caseNumber: '',
      sessionDate: '',
      facts: '',
      defenses: '',
      requests: '',
      customInstructions: '',
      caseAnalysisContext: '',
      executionMode: undefined,
      executionReport: '',
      sourceDocumentType: '',
      mandatoryRequests: '',
      caseContext: undefined,
    });
    setUploadedDocName('');
    extractedDocumentBatchRef.current = false;
    setDocumentTextInserted(false);
    setGeneratedBrief('');
    setRefineNote('');
    persistentStorage.removeItem('amin_judicial_draft_form');
    clearPersistedDraftResult();
    clearSavedDraftJobReference(userId, draftCaseFingerprint);
    persistentStorage.removeItem('amin_judicial_draft_docname');

    try { const prefix = `amin_legal_followup_draft_` + (String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_')) + '_'; for (let i = localStorage.length - 1; i >= 0; i -= 1) { const key = localStorage.key(i); if (key && key.startsWith(prefix)) { localStorage.removeItem(key); localStorage.removeItem(`${key}_pending_job`); } } } catch {}
  };

  const [draftError, setDraftError] = useState<string>('');

  // Switching cases invalidates callbacks from the previous case and restores only
  // the result saved under the new case/input fingerprint.
  useEffect(() => {
    if (generatedBriefFingerprint === draftCaseFingerprint) return;
    resultOperationRef.current += 1;
    setIsLoading(false);
    setIsRefining(false);
    setDraftError('');
    setRefineNote('');
    setGeneratedBrief(persistentStorage.getItem(draftResultStorageKey, ''));
    setGeneratedBriefFingerprint(draftCaseFingerprint);
  }, [draftCaseFingerprint, draftResultStorageKey, generatedBriefFingerprint]);

  // Restore large completed results from IndexedDB when localStorage was quota-limited.
  // A newer generation/case switch invalidates this asynchronous read.
  useEffect(() => {
    let active = true;
    const restoreId = ++draftRestoreRef.current;
    void getDraftResult(userId, draftCaseFingerprint).then((durableResult) => {
      if (!active || restoreId !== draftRestoreRef.current || !durableResult.trim()) return;
      const localResult = persistentStorage.getItem(draftResultStorageKey, '');
      if (durableResult.length >= localResult.length) {
        persistentStorage.setItem(draftResultStorageKey, durableResult);
        setGeneratedBrief(durableResult);
        setGeneratedBriefFingerprint(draftCaseFingerprint);
      }
    }).catch((error) => {
      console.warn('Durable draft result restore failed:', error);
    });
    return () => { active = false; };
  }, [userId, draftCaseFingerprint, draftResultStorageKey]);

  // Resume only when both the saved job and its payload belong to this case snapshot.
  useEffect(() => {
    let active = true;
    const operationId = ++resultOperationRef.current;
    const savedReference = getSavedDraftJobReference(userId, draftCaseFingerprint);
    if (!savedReference?.jobId) return () => { active = false; };
    setIsLoading(true);
    setGenerationStage('drafting');
    setDraftError('');
    const recoveryPayload = {
      ...formData,
      caseAnalysisContext: [
        formData.caseAnalysisContext || '',
        formData.caseContext ? JSON.stringify(formData.caseContext) : '',
      ].filter(Boolean).join('\\n\\n'),
      _draftCaseFingerprint: draftCaseFingerprint,
    };
    void resumeDraftCounterBrief(savedReference.jobId, (chunk) => {
      if (active && operationId === resultOperationRef.current) {
        const savedPartial = persistentStorage.getItem(draftResultStorageKey, '');
        const next = chunk.startsWith(savedPartial) ? chunk : savedPartial + chunk;
        persistDraftResult(next);
        setGeneratedBrief(next);
        setGeneratedBriefFingerprint(draftCaseFingerprint);
      }
    }, userId, recoveryPayload,
      (stage) => { if (active && operationId === resultOperationRef.current) setGenerationStage(stage === 'reviewing' ? 'reviewing' : 'drafting'); },
      draftCaseFingerprint,
    ).then((result) => {
      if (!active || operationId !== resultOperationRef.current) return;
      setGeneratedBrief(result);
      setGeneratedBriefFingerprint(draftCaseFingerprint);
      persistDraftResult(result);
      setRefineNote('اكتملت مهمة الصياغة المحفوظة.');
    }).catch((err: any) => {
      if (active && operationId === resultOperationRef.current) setDraftError(err?.message || 'تعذر استعادة مهمة الصياغة المحفوظة.');
    }).finally(() => {
      if (active && operationId === resultOperationRef.current) setIsLoading(false);
    });
    return () => { active = false; };
  }, [userId, draftCaseFingerprint, caseSelectionRevision]);


  const generateDraft = () => {
    if (isUploadingDoc || isLoading) return;
    if (!formData.facts.trim()) {
      setDraftError('يرجى كتابة وقائع الدعوى أو رفع ملف المستندات أولاً.');
      return;
    }
    const selectedModel = vaultModels.find((model) => model.id === selectedVaultModelId);
    if (!selectedModel) {
      setDraftError('اختر بنفسك النموذج الذي تريد أن تُبنى عليه الصياغة من قائمة خزنة المحامي أولاً.');
      return;
    }
    const requestedWorkType = formData.judicialWorkType === '__custom__'
      ? (formData.customJudicialWorkType || '').trim()
      : (formData.judicialWorkType || formData.briefType || formData.caseContext?.selectedDocumentType || '').trim();
    const normalize = (value: string) => value.toLowerCase().replace(/[ًٌٍَُِّْـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/[^\u0600-\u06FFa-z0-9\s]/gi, ' ').replace(/\s+/g, ' ').trim();
    const exactTypeMatch = Boolean(requestedWorkType && normalize(selectedModel.judicialWorkType || selectedModel.category || '').includes(normalize(requestedWorkType)));
    setPendingVaultReference({
      model: selectedModel,
      score: 0,
      exactTypeMatch,
      sameDocumentFamily: exactTypeMatch,
      sameLegalFamily: false,
      sameCourt: false,
    });
  };

  const startDraftGeneration = async (referenceModelId: string, referenceMode: 'full' | 'closest', modelSnapshot: LawModelItem, approvedTemplateAdditions: Array<{ after: string; text: string; reason?: string }> = []) => {

    draftRestoreRef.current += 1;
    resultCaseIdRef.current = formData.caseContext?.caseId || null;
    caseResultIdRef.current = formData.caseContext?.caseId ? `result-${formData.caseContext.caseId}-draft-${Date.now()}` : null;
    const operationId = ++resultOperationRef.current;
    setActiveDraftVaultModelId(referenceModelId);
    setGeneratedBriefFingerprint(draftCaseFingerprint);
    clearPersistedDraftResult();
    setIsLoading(true);
    setGenerationStage('drafting');
    setRefineNote('');
    setDraftError('');
    setGeneratedBrief('');
    try {
      const caseContextForPrompt = formData.caseContext ? {
        schemaVersion: formData.caseContext.schemaVersion,
        caseId: formData.caseContext.caseId,
        updatedAt: formData.caseContext.updatedAt,
        court: formData.caseContext.court,
        circuit: formData.caseContext.circuit,
        caseNumber: formData.caseContext.caseNumber,
        clientName: formData.caseContext.clientName,
        clientRole: formData.caseContext.clientRole,
        opponentName: formData.caseContext.opponentName,
        caseNature: formData.caseContext.caseNature,
        selectedDocumentType: formData.caseContext.selectedDocumentType,
        sessionDate: formData.caseContext.sessionDate,
        defenses: formData.caseContext.defenses,
        requests: formData.caseContext.requests,
        proceduralStage: formData.caseContext.proceduralStage,
        proceduralStageSource: formData.caseContext.proceduralStageSource,
        clientGoals: formData.caseContext.clientGoals,
        verificationNotes: formData.caseContext.verificationNotes,
        materials: (Array.isArray(formData.caseContext.materials) ? formData.caseContext.materials : [])
          .filter((item) => item.content.trim() && item.content.trim() !== String(formData.facts || '').trim())
          .map((item) => ({
            kind: item.kind,
            title: item.title,
            sourceView: item.sourceView,
            capturedAt: item.capturedAt,
            content: item.content,
          })),
      } : null;
      const caseAnalysisContextForPrompt = [
        formData.caseAnalysisContext?.trim() || '',
        caseContextForPrompt
          ? `[البيانات المنظمة المحدثة لملف القضية — لا تفترض القيم الفارغة ولا تستنتج المرحلة الإجرائية]:\n${JSON.stringify(caseContextForPrompt, null, 2)}`
          : '',
      ].filter(Boolean).join('\n\n');

      const aiText = await draftCounterBrief({
        ...formData,
        caseAnalysisContext: caseAnalysisContextForPrompt,
        judicialWorkType: formData.judicialWorkType === '__custom__' ? '' : formData.judicialWorkType,
        customJudicialWorkType: formData.customJudicialWorkType,
        briefType: formData.judicialWorkType === '__custom__'
          ? (formData.customJudicialWorkType || '').trim()
          : formData.briefType,
        userId,
        vaultReferenceModelId: referenceModelId,
        vaultReferenceModel: modelSnapshot,
        vaultReferenceMode: referenceMode,
        approvedTemplateAdditions,
      }, (chunk) => {
        if (chunk.includes('[[AMIN_TEMPLATE_APPROVAL_REQUIRED]]')) return;
        if (operationId === resultOperationRef.current) {
          const savedPartial = persistentStorage.getItem(draftResultStorageKey, '');
          persistDraftResult(savedPartial + chunk);
          setGeneratedBriefFingerprint(draftCaseFingerprint);
          setGeneratedBrief((current) => current + chunk);
        }
      }, (stage) => { if (operationId === resultOperationRef.current) setGenerationStage(stage === 'reviewing' ? 'reviewing' : 'drafting'); });
      const approvalMarkerIndex = aiText.indexOf('[[AMIN_TEMPLATE_APPROVAL_REQUIRED]]');
      if (approvalMarkerIndex >= 0 && operationId === resultOperationRef.current) {
        const approvalPayload = JSON.parse(aiText.slice(approvalMarkerIndex + '[[AMIN_TEMPLATE_APPROVAL_REQUIRED]]'.length).trim());
        const additions = Array.isArray(approvalPayload?.proposedAdditions) ? approvalPayload.proposedAdditions : [];
        if (!additions.length) throw new Error('تعذر تحديد موضع الإضافة المقترحة. لم يتم تعديل النموذج.');
        setPendingTemplateApproval({ modelId: referenceModelId, model: modelSnapshot, mode: referenceMode, additions });
        setGeneratedBrief('');
        setDraftError('');
        setRefineNote('توقفت الصياغة لحين مراجعة الفقرة الجديدة واعتمادها منك.');
        return;
      }
      if (aiText && operationId === resultOperationRef.current) {
        setGeneratedBrief(aiText);
        setGeneratedBriefFingerprint(draftCaseFingerprint);
        persistDraftResult(aiText);
        setRefineNote('تمت العملية بنجاح.');
      }
    } catch (err: any) {
      if (operationId !== resultOperationRef.current) return;
      console.warn('Draft error:', err);
      const rawMessage = String(err?.message || '');
      const looksLikeNetworkFailure = /failed to fetch|network request failed|networkerror|load failed|fetch failed/i.test(rawMessage);
      if (looksLikeNetworkFailure) {
        const partialText = persistentStorage.getItem(draftResultStorageKey, '');
        setDraftError(partialText
          ? 'انقطع الاتصال أثناء التوليد. تم الاحتفاظ بالجزء الذي وصل بالفعل؛ راجعه قبل إعادة المحاولة.'
          : 'انقطع الاتصال أثناء التوليد قبل وصول النتيجة. تحقق من الاتصال قبل إعادة المحاولة.');
      } else {
        setDraftError(err?.message || 'تعذر استكمال الصياغة حالياً.');
      }
    } finally {
      if (operationId === resultOperationRef.current) setIsLoading(false);
    }
  };

  const handleRefine = async (type: 'moreDecisive' | 'addPrecedents' | 'addProceduralDefenses' | 'auditCheck') => {
    if (!generatedDocument) return;
    const operationId = ++resultOperationRef.current;
    setIsRefining(true);
    setRefineNote('');
    const previousDraft = generatedDocument;
    setGeneratedBrief('');
    const refinementCaseContext = [
      formData.facts?.trim() ? `[وقائع القضية الأصلية]:\n${formData.facts.slice(0, 10000)}` : '',
      formData.defenses?.trim() ? `[الدفوع التي حددها المحامي]:\n${formData.defenses.slice(0, 5000)}` : '',
      formData.requests?.trim() ? `[الطلبات المحددة]:\n${formData.requests.slice(0, 3000)}` : '',
      formData.caseAnalysisContext?.trim() ? `[التحليل القانوني السابق المرتبط بالقضية]:\n${formData.caseAnalysisContext.slice(0, 10000)}` : '',
      formData.caseContext ? `[البيانات المنظمة الحالية للقضية]:\n${JSON.stringify({
        court: formData.caseContext.court,
        circuit: formData.caseContext.circuit,
        caseNumber: formData.caseContext.caseNumber,
        clientName: formData.caseContext.clientName,
        clientRole: formData.caseContext.clientRole,
        opponentName: formData.caseContext.opponentName,
        selectedDocumentType: formData.caseContext.selectedDocumentType,
        sessionDate: formData.caseContext.sessionDate,
        proceduralStage: formData.caseContext.proceduralStage,
        proceduralStageSource: formData.caseContext.proceduralStageSource,
        requests: formData.caseContext.requests,
        verificationNotes: formData.caseContext.verificationNotes,
      }, null, 2)}` : '',
      formData.customInstructions?.trim() ? `[تعليمات المحامي الحالية]:\n${formData.customInstructions.slice(0, 2000)}` : '',
    ].filter(Boolean).join('\n\n').slice(0, 28000);
    let refinementStream = '';
    try {
      const refined = await refineDraftText(previousDraft, type, (chunk) => {
        if (operationId !== resultOperationRef.current) return;
        refinementStream += chunk;
        const streamedOutput = splitLegalStrategyOutput(refinementStream);
        const streamedStrategy = streamedOutput.strategy || legalStrategyRecommendation;
        const streamedDocument = streamedOutput.document;
        setGeneratedBrief(combineLegalStrategyOutput(streamedStrategy, streamedDocument));
      }, userId, refinementCaseContext);
      if (refined && operationId === resultOperationRef.current) {
        const refinedOutput = splitLegalStrategyOutput(refined);
        const finalStrategy = refinedOutput.strategy || legalStrategyRecommendation;
        const finalDocument = refinedOutput.document || refined;
        const finalOutput = combineLegalStrategyOutput(finalStrategy, finalDocument);
        setGeneratedBrief(finalOutput);
        persistDraftResult(finalOutput);
        const notes: Record<string, string> = {
          moreDecisive: 'تم تعزيز العبارات القضائية وجعل الصياغة أكثر حسماً.',
          addPrecedents: 'تم تدعيم المذكرة بأحدث مبادئ وأحكام محكمة النقض المصرية.',
          addProceduralDefenses: 'تم إدراج الدفوع الشكلية والإجرائية المتعلقة بالنظام العام.',
          auditCheck: 'تم تدقيق التماسك اللغوي والقانوني واكتمال الطلبات الختامية.',
        };
        setRefineNote(notes[type] || 'تم تحسين المسودة بنجاح.');
      }
    } catch (err: any) {
      console.warn('Refine attempt handled silently:', err);
    } finally {
      if (operationId === resultOperationRef.current) setIsRefining(false);
    }
  };

  const copyToClipboard = async () => {
    if (!generatedDocument) return;
    const ok = await copyTextSafely(generatedDocument);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const exportToWord = async () => {
    if (!generatedDocument) return;
    const briefTitle = formData.briefType || 'مذكرة_قضائية';
    const selectedModel = activeDraftVaultModel;
    const isWordModel = /\.docx$/i.test(String(selectedModel?.originalFileName || selectedModel?.fileName || ''));
    if (selectedModel && isWordModel) {
      const originalFileId = activeDraftOriginalFileId;
      if (!originalFileId) {
        window.alert('النموذج المختار ملف Word، لكن لا يوجد ربط موثوق بملفه الأصلي في الخزنة. أعد رفع النموذج الأصلي إلى الخزنة قبل التصدير.');
        return;
      }
      try {
        const templateBlob = await downloadLegalVaultOriginalFileBlob(originalFileId, userId);
        await exportLegalDocToWord(generatedDocument, briefTitle, {
          userId, officeName, templateMode: 'manual', templateId: selectedModel.id, templateBlob,
          courtType: formData.courtType,
          workType: formData.customJudicialWorkType || formData.judicialWorkType || formData.briefType,
          facts: formData.facts, caseTitle: formData.caseTitle, caseNumber: formData.caseNumber,
          sessionDate: formData.sessionDate, clientName: formData.clientName, clientRole: formData.clientRole,
          opponentName: formData.opponentName,
        });
        return;
      } catch (error: any) {
        console.error('Original lawyer Word template export failed:', error);
        window.alert(error?.message || 'تعذر استرجاع ملف Word الأصلي للنموذج المختار.');
        return;
      }
    }
    void exportLegalDocToWord(generatedDocument, briefTitle, {
      userId, officeName, templateMode, templateId: selectedTemplateId || undefined,
      courtType: formData.courtType,
      workType: formData.customJudicialWorkType || formData.judicialWorkType || formData.briefType,
      facts: formData.facts, caseTitle: formData.caseTitle, caseNumber: formData.caseNumber,
      sessionDate: formData.sessionDate, clientName: formData.clientName, clientRole: formData.clientRole,
      opponentName: formData.opponentName,
    });
  };

  const handlePrintPdfDirectly = () => {
    window.print();
  };

  const shareBrief = async () => {
    if (!generatedDocument) return;
    await shareLegalDoc(generatedDocument, 'صياغة قضائية معتمدة', () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-3 sm:py-5 space-y-4 sm:space-y-5" style={{ fontFamily: 'Cairo, sans-serif' }}>
      {/* Top Judicial Action Bar */}
      <div className="bg-[#0f172a] border-2 border-[#b45309] rounded-2xl p-4 shadow-xl flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400">
            <Scale className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-bold text-white text-sm sm:text-base flex items-center gap-2 flex-wrap">
              <span>الصياغة القضائية الشاملة وإعداد المذكرات</span>
              <span className="text-[11px] bg-amber-950 text-amber-300 px-2 py-0.5 rounded border border-amber-500/40 font-semibold">
                وفق أصول المرافعات المصرية
              </span>
            </h2>
            <p className="text-xs text-slate-400">
              صياغة دقيقة لكافة مذكرات الدفاع، صحف الدعاوى، والطعون بالنقض.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {onSwitchTab && (
            <button
              onClick={() => onSwitchTab('vault')}
              className="px-3 py-1.5 bg-gradient-to-r from-amber-600/30 to-amber-700/40 hover:bg-amber-800 border border-amber-500/60 text-amber-300 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-sm"
              title="خزينة النماذج القضائية"
            >
              <FolderArchive className="w-4 h-4 text-amber-400" />
              <span>الخزينة ({vaultModelsCount})</span>
            </button>
          )}

          <button
            type="button"
            onClick={clearForm}
            className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 border border-slate-700 transition-all cursor-pointer"
            title="تفريغ الحقول"
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
            <span>تفريغ</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-6 items-start">
        {/* Input Panel (5 cols) */}
        <div className="lg:col-span-5 bg-[#0f172a] border border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xl text-white space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-800">
            <h3 className="font-bold text-white text-sm flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#b45309]" />
              <span>بيانات وموضوع العمل القضائي</span>
            </h3>
            <span className="text-[11px] text-amber-300 bg-[#b45309]/20 px-2 py-0.5 rounded border border-[#b45309]/40 font-semibold">
              إعداد القضية
            </span>
          </div>

          {/* Immediate Auto-Paste File Upload Zone */}
          <FileUploadZone
            userId={userId}
            recoveryScope="drafting"
            onProcessingChange={(processing) => {
              setIsUploadingDoc(processing);
              if (processing) {
                extractedDocumentBatchRef.current = false;
                setDocumentTextInserted(false);
                return;
              }

              // After the batch has finished, show the user where the extracted text was inserted.
              if (extractedDocumentBatchRef.current) {
                setDocumentTextInserted(true);
                window.requestAnimationFrame(() => {
                  window.requestAnimationFrame(() => {
                    factsTextAreaRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  });
                });
              }
            }}
            onTextExtracted={(extractedText, fileName) => {
              const trimmed = extractedText.trim();
              if (!trimmed) return;
              extractedDocumentBatchRef.current = true;
              setFormData((prev) => {
                const updatedFacts = prev.facts
                  ? `${prev.facts}\n\n========================================\n[مستند: ${fileName}]:\n${trimmed}`
                  : trimmed;
                return {
                  ...prev,
                  facts: updatedFacts,
                };
              });
              setUploadedDocName((prev) => {
                const updated = prev ? `${prev} | ${fileName}` : fileName;
                persistentStorage.setItem('amin_judicial_draft_docname', updated);
                return updated;
              });
            }}
            title="إدراج مستندات القضية (وورد / بي دي إف / صور)"
            description="ارفع عقود أو إنذارات أو محاضر شرطة ليتم استخراج نصوصها وإدراجها فوراً."
          />

          {uploadedDocName && (
            <div className="flex items-center justify-between bg-emerald-950/60 border border-emerald-500/40 rounded-xl px-3 py-2 text-xs text-emerald-300">
              <span className="font-semibold truncate">المستند: {uploadedDocName}</span>
              <button
                type="button"
                onClick={() => {
                  setUploadedDocName('');
                  setFormData((prev) => {
                    const updated = { ...prev, facts: '' };
                    persistentStorage.setJSON('amin_judicial_draft_form', updated);
                    return updated;
                  });
                  persistentStorage.removeItem('amin_judicial_draft_docname');
                }}
                className="text-rose-400 hover:text-rose-300 text-[11px] font-bold underline cursor-pointer ml-2 flex-shrink-0"
              >
                حذف المستند
              </button>
            </div>
          )}

          {formData.executionMode === 'deconstruction-transfer' && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-emerald-300">تنفيذ مباشر لتقرير التفنيد</span>
                <span className="text-[10px] text-emerald-200/80">نوع المستند مثبت من مرحلة التفنيد</span>
              </div>
              <p className="text-xs text-slate-200">
                المستند الأصلي: {formData.sourceDocumentType || 'راجع التقرير المنقول'} — المستند المطلوب: {formData.judicialWorkType || formData.briefType || 'غير محدد'}
              </p>
              <p className="text-[11px] text-slate-300">سيُنفذ المساعد التقرير والدفوع والتعليمات المنقولة دون إعادة تحليل المستند من البداية.</p>
              <button
                type="button"
                onClick={() => setFormData((prev) => ({
                  ...prev,
                  executionMode: 'free',
                  executionReport: '',
                  sourceDocumentType: '',
                  requests: prev.mandatoryRequests?.trim() || prev.requests,
                  mandatoryRequests: '',
                  customInstructions: 'هذه صياغة حرة مستقلة؛ أعد تحليل الوقائع والمستندات المتاحة وحدد الإجراء والطلبات الملائمة، مع احترام الطلبات التي حددها المحامي.',
                }))}
                className="px-3 py-1.5 rounded-lg border border-amber-500/50 bg-amber-950/40 text-amber-200 text-xs font-bold"
              >
                التحويل إلى الصياغة الحرة
              </button>
            </div>
          )}

          {/* General Judicial Task Selector — free writing stays independent */}
          <div className="bg-slate-900/90 border border-amber-600/40 rounded-xl p-3.5 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-bold text-amber-300 flex items-center gap-1.5">
                <Scale className="w-4 h-4 text-amber-400" />
                <span>ماذا تريد أن يكتب أو يفعل المساعد؟</span>
              </label>
              <span className="text-[10px] bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded border border-amber-500/30 font-bold">
                يختار المرجع تلقائياً
              </span>
            </div>

            <select
              value={formData.judicialWorkType || ''}
              disabled={formData.executionMode === 'deconstruction-transfer'}
              onChange={(e) => {
                const val = e.target.value;
                if (val === '__custom__') {
                  setFormData((prev) => ({
                    ...prev,
                    judicialWorkType: '__custom__',
                    customJudicialWorkType: '',
                    briefType: '',
                  }));
                } else {
                  const roleHint = judicialWorkCategories[0].options.find((o) => o.id === val)?.roleHint || '';
                  setFormData((prev) => ({
                    ...prev,
                    judicialWorkType: val,
                    customJudicialWorkType: '',
                    briefType: val,
                    clientRole: (!prev.clientRole || prev.clientRole === 'مدعى عليه') && roleHint ? roleHint : prev.clientRole,
                  }));
                }
              }}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2.5 text-xs text-white focus:outline-none focus:border-[#b45309] cursor-pointer"
            >
              <option value="">-- اختر المهمة العامة أو اتركها للتحديد التلقائي --</option>
              {judicialWorkCategories[0].options.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>

            {formData.executionMode === 'deconstruction-transfer' && (
              <p className="text-[11px] text-emerald-300">تم تثبيت نوع المستند المحدد في التفنيد. لتحريره، حوّل المهمة أولاً إلى الصياغة الحرة.</p>
            )}
            {(formData.judicialWorkType === '__custom__' || formData.customJudicialWorkType) && (
              <div className="bg-gradient-to-r from-amber-950/60 via-slate-900 to-amber-950/60 border-2 border-amber-500/60 rounded-xl p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-amber-300 flex items-center gap-1.5">
                    <Edit3 className="w-3.5 h-3.5 text-amber-400" />
                    <span>اكتب المهمة المطلوبة بالتحديد:</span>
                  </label>
                  <span className="text-[10px] text-amber-200 bg-amber-900/80 px-2 py-0.5 rounded border border-amber-500/50 font-semibold">
                    مهمة مخصصة
                  </span>
                </div>
                <input
                  type="text"
                  value={formData.customJudicialWorkType || ''}
                  onChange={(e) =>
                    setFormData((prev) => ({
                      ...prev,
                      customJudicialWorkType: e.target.value,
                      judicialWorkType: '__custom__',
                      briefType: e.target.value,
                    }))
                  }
                  placeholder="مثال: إعداد طلب عارض أو الرد على مستند محدد..."
                  className="w-full bg-slate-950 border border-amber-400/60 rounded-lg p-2.5 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:ring-1 focus:ring-amber-400"
                />
              </div>
            )}

            <p className="text-[11px] text-slate-400 leading-relaxed">
              اترك الاختيار فارغاً ليحدد المساعد نوع المستند من الوقائع، أو اختر نوع العمل من القائمة، أو اكتب أي عمل غير مدرج. القائمة موسعة وليست حصراً للأعمال القانونية والقضائية.
            </p>
          </div>

          <div className="text-xs">
            <label className="block text-[11px] font-bold text-amber-300 mb-1">اسم / عنوان ملف القضية (لتمييزه في القائمة):</label>
            <input
              type="text"
              value={formData.caseTitle || ''}
              onChange={(e) => setFormData((prev) => ({ ...prev, caseTitle: e.target.value }))}
              placeholder="مثال: قضية تعويض — شركة النور ضد أحمد"
              className="w-full bg-slate-900 border border-amber-500/40 rounded-lg p-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#b45309]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">المحكمة المختصة:</label>
              <input
                type="text"
                value={formData.courtType}
                onChange={(e) => setFormData({ ...formData, courtType: e.target.value })}
                placeholder="محكمة استئناف القاهرة..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#b45309]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">وصف المهمة / عنوان العمل:</label>
              <input
                type="text"
                value={formData.briefType}
                onChange={(e) => setFormData({ ...formData, briefType: e.target.value })}
                placeholder="اختياري: وصف مختصر للمهمة الحالية..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-[#b45309]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">الدائرة:</label>
              <input
                type="text"
                value={formData.circuit}
                onChange={(e) => setFormData({ ...formData, circuit: e.target.value })}
                placeholder="الدائرة (7) مدني..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-[#b45309]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">رقم الدعوى والسنة:</label>
              <input
                type="text"
                value={formData.caseNumber}
                onChange={(e) => setFormData({ ...formData, caseNumber: e.target.value })}
                placeholder="مثال: 1420 لسنة 2024..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-[#b45309]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">اسم الموكل وصفته:</label>
              <input
                type="text"
                value={formData.clientName}
                onChange={(e) => setFormData({ ...formData, clientName: e.target.value })}
                placeholder="السيد / ... (مدعى عليه)..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-[#b45309]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">اسم الخصم وصفته:</label>
              <input
                type="text"
                value={formData.opponentName}
                onChange={(e) => setFormData({ ...formData, opponentName: e.target.value })}
                placeholder="السيد / ... (المدعي)..."
                className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-[#b45309]"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-bold text-amber-300" htmlFor="judicial-facts-textarea">وقائع الدعوى:</label>
              <div className="flex items-center gap-2 flex-wrap">
                <VoiceDictateButton
                  onTranscript={(text) => {
                    setFormData((prev) => {
                      const updated = {
                        ...prev,
                        facts: prev.facts ? `${prev.facts} ${text}` : text,
                      };
                      persistentStorage.setJSON('amin_judicial_draft_form', updated);
                      return updated;
                    });
                  }}
                  title="إملاء وقائع الدعوى"
                />
                {documentTextInserted && (
                  <span className="text-[10px] text-emerald-300 font-bold" role="status">
                    تم إدراج النص المستخرج هنا
                  </span>
                )}
                <span className="text-[10px] text-slate-400 font-mono">
                  {formData.facts.length} حرف
                </span>
              </div>
            </div>
            <textarea
              id="judicial-facts-textarea"
              ref={factsTextAreaRef}
              rows={6}
              value={formData.facts}
              onChange={(e) => {
                const val = e.target.value;
                setFormData((prev) => {
                  const updated = { ...prev, facts: val };
                  persistentStorage.setJSON('amin_judicial_draft_form', updated);
                  return updated;
                });
              }}
              className="w-full bg-slate-900 text-white border border-slate-700 rounded-xl p-3 text-xs sm:text-sm leading-relaxed focus:outline-none focus:border-[#b45309] font-sans"
              placeholder="اكتب وقائع الدعوى هنا أو ارفع ملف وورد أو ملف بي دي إف..."
            ></textarea>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-bold text-slate-300">أوجه الدفاع والدفوع القانونية:</label>
              <VoiceDictateButton
                onTranscript={(text) => {
                  setFormData((prev) => {
                    const updated = {
                      ...prev,
                      defenses: prev.defenses ? `${prev.defenses} ${text}` : text,
                    };
                    persistentStorage.setJSON('amin_judicial_draft_form', updated);
                    return updated;
                  });
                }}
                title="إملاء الدفوع"
              />
            </div>
            <textarea
              rows={3}
              value={formData.defenses}
              onChange={(e) => {
                const val = e.target.value;
                setFormData((prev) => {
                  const updated = { ...prev, defenses: val };
                  persistentStorage.setJSON('amin_judicial_draft_form', updated);
                  return updated;
                });
              }}
              className="w-full bg-slate-900 text-white border border-slate-700 rounded-xl p-2.5 text-xs leading-relaxed focus:outline-none focus:border-[#b45309]"
              placeholder="الدفع بعدم القبول، التقادم، بطلان الإعلان..."
            ></textarea>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-300 mb-1">الطلبات الختامية:</label>
            <input
              type="text"
              value={formData.requests}
              onChange={(e) => {
                const val = e.target.value;
                setFormData((prev) => {
                  const updated = { ...prev, requests: val };
                  persistentStorage.setJSON('amin_judicial_draft_form', updated);
                  return updated;
                });
              }}
              placeholder="رفض الدعوى وإلزام رافعها المصاريف..."
              className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-[#b45309]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-amber-300 mb-1">تعليمات خاصة للمساعد القضائي:</label>
            <input
              type="text"
              value={formData.customInstructions || ''}
              onChange={(e) => {
                const val = e.target.value;
                setFormData((prev) => {
                  const updated = { ...prev, customInstructions: val };
                  persistentStorage.setJSON('amin_judicial_draft_form', updated);
                  return updated;
                });
              }}
              placeholder="مثال: التركيز على حكم نقض محدد، أسلوب شديد الحزم..."
              className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2 text-xs text-white focus:outline-none focus:border-[#b45309]"
            />
          </div>

          <div className="rounded-xl border border-amber-500/50 bg-slate-950/70 p-3 space-y-2">
            <label className="block text-xs font-bold text-amber-200" htmlFor="lawyer-vault-model-select">اختر بنفسك النموذج الذي ستُبنى عليه الصياغة:</label>
            <select id="lawyer-vault-model-select" value={selectedVaultModelId} onChange={(e) => {
              setSelectedVaultModelId(e.target.value);
              persistentStorage.setItem(`amin_drafting_vault_model_${sanitizeDraftJobUserId(userId)}`, e.target.value);
            }} className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-xs text-white">
              <option value="">-- اختر نموذجًا محددًا من خزنتك --</option>
              {vaultModels.map((model) => <option key={model.id} value={model.id}>{model.title} — {model.judicialWorkType || model.category || 'غير مصنف'}{model.originalFileId || /\.docx$/i.test(model.originalFileName || model.fileName || '') ? ' · Word أصلي مرتبط' : ''}</option>)}
            </select>
            <p className="text-[10px] leading-5 text-slate-400">لن يختار أمين نموذجًا بدلاً منك. النموذج الذي تحدده هنا هو المرجع النصي الحاكم، وإذا كان له ملف DOCX أصلي فسيُستخدم الملف نفسه عند تصدير المستند.</p>
          </div>

          {pendingTemplateApproval && (
            <div className="rounded-xl border border-sky-400/60 bg-slate-950 p-4 space-y-3" role="dialog" aria-modal="true" aria-labelledby="template-approval-title">
              <h4 id="template-approval-title" className="text-sm font-bold text-sky-200">موافقتك مطلوبة قبل إضافة فقرة جديدة</h4>
              <p className="text-xs leading-6 text-slate-300">النموذج لا يحتوي على هذه الفقرة، ولذلك لم يضفها أمين تلقائياً. راجع النص ووافق عليه فقط إذا كنت تريد إدراجه.</p>
              {pendingTemplateApproval.additions.map((addition, index) => (
                <div key={index} className="rounded-lg border border-slate-700 bg-slate-900 p-3 space-y-2 text-xs">
                  <p className="text-amber-200 font-bold">الفقرة المقترحة {index + 1}</p>
                  {addition.reason && <p className="text-slate-400">{addition.reason}</p>}
                  <p className="whitespace-pre-wrap leading-7 text-slate-100">{addition.text}</p>
                </div>
              ))}
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => { const pending = pendingTemplateApproval; if (!pending) return; setPendingTemplateApproval(null); void startDraftGeneration(pending.modelId, pending.mode, pending.model, pending.additions); }} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-600">أوافق على إضافة الفقرة وواصل</button>
                <button type="button" onClick={() => { setPendingTemplateApproval(null); setDraftError('تم إيقاف الصياغة؛ لم تتم إضافة الفقرة المقترحة.'); }} className="rounded-lg border border-rose-500/50 bg-rose-950/40 px-3 py-2 text-xs font-bold text-rose-200 hover:bg-rose-900/50">رفض الإضافة وإيقاف الصياغة</button>
              </div>
            </div>
          )}
          {pendingVaultReference && (
            <div className="rounded-xl border border-amber-400/60 bg-slate-950 p-4 space-y-3" role="dialog" aria-modal="true" aria-labelledby="vault-reference-review-title">
              <div className="flex items-center justify-between gap-2">
                <h4 id="vault-reference-review-title" className="text-sm font-bold text-amber-200">تأكيد النموذج الذي اخترته قبل الصياغة</h4>
                <span className="text-[10px] rounded-full border border-amber-500/40 px-2 py-1 text-amber-200">اختيارك اليدوي</span>
              </div>
              <div className="rounded-lg border border-slate-700 bg-slate-900 p-3 space-y-1 text-xs text-slate-200">
                <p><strong className="text-white">اسم النموذج:</strong> {pendingVaultReference.model.title}</p>
                <p><strong className="text-white">نوعه بالخزينة:</strong> {pendingVaultReference.model.judicialWorkType || pendingVaultReference.model.category || 'غير محدد'}</p>
                <p><strong className="text-white">حالة المطابقة:</strong> {pendingVaultReference.exactTypeMatch ? 'نوع النموذج قريب من نوع العمل المطلوب.' : 'قد يختلف نوع النموذج عن نوع العمل المطلوب؛ لن يُغيّر أمين نوع المستند من تلقاء نفسه.'}</p>
                <p><strong className="text-white">مصدر الاختيار:</strong> أنت اخترت هذا النموذج صراحةً من قائمة الخزنة، ولن يستبدله النظام بمرشح آخر.</p>
              </div>
              <div className="space-y-2">
                <p className="text-xs font-bold text-amber-200">اختر أحد الخيارين لطريقة استخدام نموذجك:</p>
                <label className="flex items-start gap-2 rounded-lg border border-slate-700 p-3 text-xs text-slate-200">
                  <input type="radio" name="vault-reference-mode" checked={vaultReferenceMode === 'full'} onChange={() => setVaultReferenceMode('full')} />
                  <span><strong>الخيار الأول: استخدام النموذج نفسه حرفياً</strong><span className="block text-slate-400">حافظ على عباراتي وجُملي ومفرداتي وترتيب فقراتي وشكل النموذج كما هي، واستبدل بيانات ووقائع القضية القديمة بالجديدة فقط، دون إضافة أو حذف من عندك. يُستخدم عند وجود نموذج مطابق.</span></span>
                </label>
                <label className="flex items-start gap-2 rounded-lg border border-slate-700 p-3 text-xs text-slate-200">
                  <input type="radio" name="vault-reference-mode" checked={vaultReferenceMode === 'closest'} onChange={() => setVaultReferenceMode('closest')} />
                  <span><strong>الخيار الثاني: أقرب نموذج مع أسلوبي وشكلي</strong><span className="block text-slate-400">استخدم أقرب نموذج من خزنتي، وخذ منه طريقة الكتابة والعبارات وبصمة أسلوبي، وكذلك الشكل وترتيب الأقسام والتنسيق، مع تكييفه لنوع المستند الجديد دون استخدام أي نموذج عام.</span></span>
                </label>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-400">لن تبدأ الصياغة قبل اختيارك. لا تستخدم قوالب عامة؛ النموذج المختار من خزنتك هو المرجع، وتُستبدل بيانات القضية القديمة ببيانات القضية الحالية فقط.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => { const id = pendingVaultReference.model.id; setPendingVaultReference(null); void startDraftGeneration(id, vaultReferenceMode, pendingVaultReference.model); }} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-600">اعتماد الاختيار وبدء الصياغة</button>
                <button type="button" onClick={() => setPendingVaultReference(null)} className="rounded-lg border border-slate-600 px-3 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800">العودة لاختيار نموذج آخر</button>
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={generateDraft}
            disabled={isLoading || isUploadingDoc}
            className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-[#b45309] via-amber-600 to-[#b45309] hover:from-amber-600 hover:to-amber-700 text-white font-bold text-sm sm:text-base shadow-xl shadow-[#b45309]/30 border border-amber-400/50 flex items-center justify-center gap-2 transition-all disabled:opacity-50 cursor-pointer active:scale-[0.98]"
          >
            {isUploadingDoc ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin text-amber-200" />
                <span>جارٍ معالجة المستند...</span>
              </>
            ) : isLoading ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin text-amber-200" />
                <span>جارٍ الصياغة القضائية المكتملة...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-5 h-5 text-amber-200" />
                <span>الصياغة القانونية</span>
              </>
            )}
          </button>
          {vaultModelsCount === 0 && (
            <div role="status" className="mt-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs leading-relaxed text-amber-200">
              تنبيه: لا توجد نماذج شخصية محفوظة في خزنة هذا الحساب. لن يبدأ التوليد حتى تضيف نموذجاً من مكتبتك، وذلك لمنع إنشاء صياغة عامة على أنها مستند مستند إلى أسلوبك.
            </div>
          )}
        </div>

        {/* Output Panel (7 cols) */}
        <div className="lg:col-span-7 flex flex-col gap-3">
          <div className="bg-[#0f172a] border-2 border-[#b45309] rounded-2xl p-4 sm:p-5 shadow-2xl flex-1 flex flex-col min-h-[520px] sm:min-h-[680px]">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-emerald-950/80 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                  <FileCheck2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base flex items-center gap-2">
                    <span>المحرر القضائي النهائي</span>
                    <span className="text-[10px] bg-amber-950/80 text-amber-300 px-2 py-0.5 rounded border border-amber-500/40 font-semibold">
                      جاهز للإيداع والطباعة
                    </span>
                  </h3>
                  {generatedBrief && (
                    <span className="text-[11px] text-slate-400">
                      {generatedDocument.split(/\s+/).filter(Boolean).length} كلمة | {generatedDocument.length} حرف
                    </span>
                  )}
                </div>
              </div>

              {legalStrategyRecommendation && (
                <div className="no-print mb-3 rounded-xl border border-amber-500/40 bg-amber-950/30 p-3 text-right">
                  <div className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-200">
                    <Sparkles className="h-4 w-4" />
                    <span>التوصية الاستراتيجية للمحامي — خارج المستند</span>
                  </div>
                  <div className="whitespace-pre-wrap text-xs leading-7 text-slate-200">{legalStrategyRecommendation}</div>
                </div>
              )}
              {generatedBrief && (
                <div className="w-full flex flex-wrap items-center gap-2 rounded-lg border border-slate-700 bg-slate-950/60 p-2">
                  {activeDraftHasOriginalWord ? (
                    <span className="text-[11px] font-bold text-emerald-300">سيُستخدم ملف Word الأصلي للنموذج المختار: {activeDraftVaultModel.title}</span>
                  ) : (
                    <>
                      <label className="text-[11px] font-bold text-slate-300" htmlFor="word-template-mode">قالب الطباعة المستقل:</label>
                      <select id="word-template-mode" value={templateMode} onChange={(e) => setTemplateMode(e.target.value as 'auto' | 'manual')} className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white">
                        <option value="auto">اختيار تلقائي حسب نوع القضية</option>
                        <option value="manual">أختار قالبًا بنفسي</option>
                      </select>
                      {templateMode === 'manual' && (
                        <select value={selectedTemplateId} onChange={(e) => setSelectedTemplateId(e.target.value)} className="min-w-[180px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white">
                          <option value="">اختر قالب وورد محفوظًا</option>
                          {wordTemplates.map((template) => <option key={template.id} value={template.id}>{template.title} — {template.courtType} / {template.workType}</option>)}
                        </select>
                      )}
                      <span className="text-[10px] text-slate-400">{wordTemplates.length ? `${wordTemplates.length} قالب وورد مستقل` : 'لا توجد قوالب Word مستقلة محفوظة'}</span>
                    </>
                  )}
                </div>
              )}
              {generatedBrief && (
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={copyToClipboard}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer border border-slate-700 shadow-sm"
                    title="نسخ"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? 'تم النسخ!' : 'نسخ النص'}</span>
                  </button>
                  <button
                    onClick={exportToWord}
                    className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-md transition-colors cursor-pointer"
                    title="تصدير وورد باستخدام القالب المختار إن توفر"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>تصدير وورد</span>
                  </button>
                  <button type="button" onClick={() => onOpenInEditor?.(generatedDocument, formData.briefType || 'مستند قضائي')} className="px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-md transition-colors cursor-pointer" title="فتح المستند الحالي داخل محرر المستندات الذكي">
                    <FileText className="w-3.5 h-3.5" /><span>فتح في المحرر</span>
                  </button>
                  <button
                    onClick={handlePrintPdfDirectly}
                    className="px-3 py-1.5 rounded-lg bg-[#b45309] hover:bg-amber-600 text-white text-xs font-bold flex items-center gap-1.5 shadow-md transition-colors cursor-pointer"
                    title="طباعة / ملف بي دي إف"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    <span>طباعة / ملف بي دي إف</span>
                  </button>
                </div>
              )}
            </div>

            {generatedBrief && (
              <AppliedRulesAuditBadge
                workType={formData.customJudicialWorkType || formData.judicialWorkType || formData.briefType || 'يُحدَّد وفق الوقائع'}
                courtType={formData.courtType}
                circuit={formData.circuit}
                customInstructions={formData.customInstructions}
              />
            )}

            {/* Quick Refinements Bar */}
            {generatedBrief && (
              <div className="bg-slate-900 border border-slate-700 rounded-xl p-2.5 mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs text-amber-300 font-bold">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  <span>تحسينات فورية بنقرة واحدة:</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    onClick={() => handleRefine('moreDecisive')}
                    disabled={isRefining}
                    className="text-xs px-2.5 py-1 rounded bg-slate-800 hover:bg-[#b45309]/40 border border-slate-700 text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    أكثر حسماً وقوة
                  </button>
                  <button
                    onClick={() => handleRefine('addPrecedents')}
                    disabled={isRefining}
                    className="text-xs px-2.5 py-1 rounded bg-slate-800 hover:bg-[#b45309]/40 border border-slate-700 text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    تعزيز بأحكام النقض
                  </button>
                  <button
                    onClick={() => handleRefine('addProceduralDefenses')}
                    disabled={isRefining}
                    className="text-xs px-2.5 py-1 rounded bg-slate-800 hover:bg-[#b45309]/40 border border-slate-700 text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    إضافة دفوع شكلية
                  </button>
                  <button
                    onClick={() => handleRefine('auditCheck')}
                    disabled={isRefining}
                    className="text-xs px-2.5 py-1 rounded bg-emerald-950 hover:bg-emerald-900 border border-emerald-600/40 text-emerald-200 cursor-pointer disabled:opacity-50"
                  >
                    تدقيق شامل
                  </button>
                </div>
              </div>
            )}

            {refineNote && (
              <div className="bg-emerald-950/70 border border-emerald-500/40 rounded-lg px-3 py-2 text-xs text-emerald-200 mb-3 flex items-center gap-2 animate-in fade-in">
                <ShieldCheck className="w-4 h-4 text-emerald-400 flex-shrink-0" />
                <span>{refineNote}</span>
              </div>
            )}

            {generatedBrief && (
              <div className="bg-[#1e293b] border border-slate-700 rounded-xl p-2.5 mb-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2">
                  <span className="text-slate-300 font-bold flex items-center gap-1">
                    <Type className="w-3.5 h-3.5 text-amber-400" />
                    نوع الخط:
                  </span>
                  <div className="bg-slate-900 p-0.5 rounded-lg border border-slate-700 flex">
                    <button
                      type="button"
                      onClick={() => setFontFamily('traditional')}
                      className={`px-3 py-1 rounded text-xs transition-all cursor-pointer ${
                        fontFamily === 'traditional'
                          ? 'bg-[#b45309] text-white font-bold shadow'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Traditional Arabic
                    </button>
                    <button
                      type="button"
                      onClick={() => setFontFamily('amiri')}
                      className={`px-3 py-1 rounded text-xs transition-all cursor-pointer ${
                        fontFamily === 'amiri'
                          ? 'bg-[#b45309] text-white font-bold shadow'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Amiri (النسخ)
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-1">
                    <span className="text-slate-300 font-bold">الحجم:</span>
                    <div className="flex items-center bg-slate-900 border border-slate-700 rounded-lg p-0.5">
                      <button
                        type="button"
                        onClick={() => setFontSizePt((prev) => Math.max(14, prev - 1))}
                        className="p-1 hover:bg-slate-800 rounded text-slate-300 cursor-pointer"
                        title="تصغير"
                      >
                        <ZoomOut className="w-3.5 h-3.5" />
                      </button>
                      <span className="px-2 text-xs font-bold text-amber-300 min-w-[2.5rem] text-center font-mono">
                        {fontSizePt}pt
                      </span>
                      <button
                        type="button"
                        onClick={() => setFontSizePt((prev) => Math.min(26, prev + 1))}
                        className="p-1 hover:bg-slate-800 rounded text-slate-300 cursor-pointer"
                        title="تكبير"
                      >
                        <ZoomIn className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setIsLiveEditing(!isLiveEditing)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                      isLiveEditing
                        ? 'bg-amber-600 text-white shadow'
                        : 'bg-slate-800 text-slate-300 hover:text-white border border-slate-700'
                    }`}
                  >
                    {isLiveEditing ? <Eye className="w-3.5 h-3.5" /> : <Edit3 className="w-3.5 h-3.5" />}
                    <span>{isLiveEditing ? 'معاينة القراءة' : 'تعديل النص مباشرة'}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="flex-1 bg-[#1e293b] border-2 border-slate-700/80 rounded-2xl p-4 sm:p-6 overflow-y-auto max-h-[850px] shadow-inner text-slate-100 relative">
              {isLoading ? (
                <div className="h-full flex flex-col items-center justify-center py-24 sm:py-28 text-center gap-4">
                  <div className="w-16 h-16 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-amber-400 animate-pulse">
                    <Scale className="w-8 h-8" />
                  </div>
                  <div>
                    <h4 className="text-white font-bold text-base mb-1">
                      {generationStage === 'reviewing' ? 'انتهت مرحلة إعداد المستند — جارٍ الآن إجراء المراجعة القانونية...' : 'جارٍ إعداد المستند القضائي وفق الأصول المصرية...'}
                    </h4>
                    <p className="text-xs text-slate-400 max-w-md">
                      {generationStage === 'reviewing' ? 'يفحص أمين النصوص القانونية والأحكام ومدى انطباقها، ثم يصدر النسخة النهائية.' : 'يعمل Gemini على إعداد المستند المطلوب؛ ستبدأ المراجعة القانونية تلقائياً بعد اكتمال المسودة.'}
                    </p>
                  </div>
                  <Loader2 className="w-6 h-6 animate-spin text-amber-400 mt-2" />
                </div>
              ) : generatedDocument ? (
                isLiveEditing ? (
                  <textarea
                    rows={26}
                    value={generatedDocument}
                    onChange={(e) => {
                      const updated = combineLegalStrategyOutput(legalStrategyRecommendation, e.target.value);
                      setGeneratedBrief(updated);
                      persistDraftResult(updated);
                    }}
                    className="w-full p-4 border border-amber-500/60 rounded-xl text-white bg-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500 font-sans"
                    style={{
                      fontSize: `${fontSizePt}pt`,
                      lineHeight: 2.2,
                    }}
                  ></textarea>
                ) : (
                  <div
                    className="text-slate-100 whitespace-pre-wrap text-justify tracking-wide leading-[2.4] select-text selection:bg-amber-500/40 selection:text-white"
                    style={{
                      fontFamily:
                        fontFamily === 'traditional'
                          ? "'Traditional Arabic', 'Amiri', serif"
                          : "'Amiri', serif",
                      fontSize: `${fontSizePt}pt`,
                    }}
                  >
                    {generatedDocument}
                  </div>
                )
              ) : draftError ? (
                <div className="h-full flex flex-col items-center justify-center py-16 sm:py-20 text-center gap-3 max-w-md mx-auto">
                  <div className="w-14 h-14 rounded-2xl bg-rose-950/60 border border-rose-500/50 flex items-center justify-center text-rose-400">
                    <AlertTriangle className="w-8 h-8" />
                  </div>
                  <h4 className="text-base font-bold text-rose-300">
                    تعذر إتمام الصياغة
                  </h4>
                  <p className="text-xs text-rose-200/90 leading-relaxed bg-rose-950/40 p-3 rounded-xl border border-rose-900">
                    {draftError}
                  </p>
                  <button
                    type="button"
                    onClick={generateDraft}
                    className="mt-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-600 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>إعادة المحاولة</span>
                  </button>
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center py-24 sm:py-28 text-center text-slate-400 gap-3">
                  <FileText className="w-14 h-14 text-slate-600" />
                  <h4 className="text-base font-bold text-slate-300">
                    نص العمل القضائي سيظهر هنا
                  </h4>
                  <p className="text-xs max-w-md leading-relaxed text-slate-400">
                    املأ البيانات والوقائع على اليمين ثم اضغط زر الصياغة القضائية لإنشاء المذكرة كاملة.
                  </p>
                </div>
              )}
            </div>
            <LegalStatuteVerificationReport raw={statuteVerification.report} />

            {generatedBrief && (
              <div className="bg-slate-900/90 border border-slate-700/80 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 shadow-md">
                <div className="flex items-center gap-2 text-xs text-emerald-300 font-bold">
                  <Sparkles className="w-4 h-4 text-emerald-400" />
                  <span>خيارات التصدير:</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={copyToClipboard}
                    className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer border border-slate-600 shadow"
                    title="نسخ النص"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5 text-amber-300" />}
                    <span>{copied ? 'تم النسخ!' : 'نسخ النص'}</span>
                  </button>
                  <button
                    onClick={shareBrief}
                    className="px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-600 text-white text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer shadow border border-blue-500/50"
                    title="مشاركة"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>مشاركة</span>
                  </button>
                  <button
                    onClick={exportToWord}
                    className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-bold flex items-center gap-1.5 shadow transition-all cursor-pointer"
                    title="تصدير بصيغة وورد"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>تصدير وورد</span>
                  </button>
                  <button
                    onClick={handlePrintPdfDirectly}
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
      {generatedBrief && <LegalFactsCompletenessReview
        sources={[
          { label: 'وقائع الصياغة الحالية', text: formData.facts || '' },
          { label: 'دفوع المحامي', text: formData.defenses || '' },
          { label: 'طلبات المحامي', text: formData.requests || '' },
          ...(formData.caseContext ? [{ label: 'ملف القضية والمستندات', text: JSON.stringify(formData.caseContext) }] : []),
        ].filter((source) => source.text.trim())}
        generatedText={generatedDocument}
        isComplete={!isLoading && !isRefining}
      />}
      {generatedBrief && <LegalFollowupChat taskType="draft" userId={userId} originalContext={JSON.stringify(formData)} result={generatedDocument} onResultChange={(nextResult) => { const updated = combineLegalStrategyOutput(legalStrategyRecommendation, nextResult); setGeneratedBrief(updated); persistDraftResult(updated); }} />}
    </div>
  );
};
