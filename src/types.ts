export type CourtJurisdiction = string;
export type BriefType = string;

export type CaseMaterialKind = 'case_facts' | 'opponent_pleading' | 'prior_legal_analysis' | 'supporting_document' | 'drafting_snapshot';

export interface LegalCaseMaterial {
  id: string;
  kind: CaseMaterialKind;
  title: string;
  content: string;
  sourceView: 'qualification' | 'deconstruction' | 'drafting';
  capturedAt: string;
}

export interface LegalCaseResult {
  id: string;
  kind: 'deconstruction' | 'reply' | 'drafting' | 'qualification';
  title: string;
  content: string;
  sourceText?: string;
  sourceContext?: string;
  createdAt: string;
  updatedAt: string;
}

export interface DeconstructionExecutionPacket {
  source: 'deconstruction';
  documentType: string;
  facts: string;
  defenses: string;
  requests: string;
  requestsMode: 'lawyer_defined' | 'deconstruction_recommended';
  executionPlan: string;
  caseMetadata: {
    caseTitle?: string;
    courtType?: string;
    circuit?: string;
    caseNumber?: string;
    clientName?: string;
    clientRole?: string;
    opponentName?: string;
    sessionDate?: string;
    caseNature?: string;
    proceduralStage?: string;
    clientGoals?: string;
  };
}

export interface DeconstructionDraftingTransfer {
  /** وقائع مستخلصة من التقرير، مع التمييز بين الثابت وادعاءات الخصم. */
  facts: string;
  /** شرح النزاع كاملاً والدفوع المقترحة وملاحظات إعداد المستند. */
  defenses: string;
  /** نوع المستند القضائي الذي انتهى إليه التفنيد أو اختاره المحامي. */
  documentType: string;
  /** الطلبات الحرفية للمحامي أو الطلبات التي أوصى بها التفنيد عند عدم تحديده لها. */
  requests?: string;
  requestsMode?: 'lawyer_defined' | 'deconstruction_recommended';
  /** الخطة التنفيذية الكاملة التي أعدها التفنيد للصائغ. */
  executionPlan?: string;
  caseMetadata?: DeconstructionExecutionPacket['caseMetadata'];
  caseNature?: string;
  analysisContext?: string;
  sourceDocumentText?: string;
}

export interface SmartDocumentEditorRequest {
  documentText: string;
  command: string;
  selectedText?: string;
  referenceText?: string;
  userId?: string;
}

export interface LegalCaseContext {
  schemaVersion: 1;
  caseId: string;
  caseTitle?: string;
  updatedAt: string;
  court: string;
  circuit: string;
  caseNumber: string;
  clientName: string;
  clientRole: string;
  opponentName: string;
  caseNature: string;
  selectedDocumentType: string;
  sessionDate: string;
  defenses: string;
  requests: string;
  proceduralStage: string;
  proceduralStageSource: 'lawyer_provided' | 'not_provided';
  clientGoals: string;
  materials: LegalCaseMaterial[];
  results?: LegalCaseResult[];
  priorAnalysis: Array<{
    type: 'qualification' | 'deconstruction';
    content: string;
    capturedAt: string;
  }>;
  verificationNotes: string[];
}

export interface DraftingFormData {
  caseTitle?: string;
  courtType: string;
  circuit: string;
  briefType: string;
  judicialWorkType?: string;
  customJudicialWorkType?: string;
  clientRole: string;
  clientName: string;
  opponentName: string;
  caseNumber: string;
  sessionDate: string;
  facts: string;
  defenses: string;
  requests: string;
  customInstructions?: string;
  caseAnalysisContext?: string;
  /** Free drafting keeps the case-analysis workflow; deconstruction mode executes its sealed handoff packet. */
  draftingMode?: 'free' | 'deconstruction_execution';
  executionPacket?: DeconstructionExecutionPacket;
  caseContext?: LegalCaseContext;
  exemplarBrief?: string;
  useFewShot?: boolean;
}

export interface OpponentDeconstructionResult {
  detectedWorkType: string;
  closingRequests: string[];
  legalGrounds: string[];
  substantiveDefensesAndFlaws: string[];
  recommendedRebuttalStrategy: string[];
  counterBrief: string;
  appliedModelName?: string;
  rawAnalysisText?: string;
}

export interface LegalDefense {
  id: string;
  category: 'مدني' | 'جنائي' | 'إداري مجلس دولة' | 'أسرة وأحوال شخصية' | 'شيكات وإيصالات أمانة' | 'إجراءات ومواعيد';
  name: string;
  statute: string;
  article: string;
  legalBasis: string;
  cassationRule: string;
  draftingSnippet: string;
}

export interface CasePreset {
  id: string;
  title: string;
  description: string;
  category: 'مدني' | 'جنائي' | 'إداري' | 'أسرة';
  data: Partial<DraftingFormData> & { opponentBrief?: string; ourPosition?: string };
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  credits: number;
  planName: string;
}

export interface LawModelItem {
  id: string;
  title: string;
  category: string;
  judicialWorkType?: string;
  content: string;
  weight: number; // 1 to 5
  notes?: string;
  fileName?: string;
  createdAt: string;
  source: 'uploaded' | 'custom' | 'system';
}

export interface PlatformPackage {
  id: string;
  name: string;
  credits: number;
  price: string;
  numericPrice?: number;
  badge?: string;
  popular?: boolean;
  description: string;
  features: string[];
  enabled?: boolean;
}
