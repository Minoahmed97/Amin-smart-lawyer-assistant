import { LegalCaseContext } from '../types.ts';
import { persistentStorage } from '../utils/persistentStorage.ts';

export interface LegalCaseRecord {
  case_id: string;
  case_data: LegalCaseContext;
  created_at?: string;
  updated_at?: string;
}

const safeUserKey = (userId: string) => String(userId || 'owner').replace(/[^a-zA-Z0-9_-]/g, '_');
const localKey = (userId: string) => `amin_legal_case_files_local_${safeUserKey(userId)}`;

function readLocalCases(userId: string): LegalCaseRecord[] {
  const rows = persistentStorage.getJSON<LegalCaseRecord[]>(localKey(userId), []);
  return Array.isArray(rows)
    ? rows.filter((row) => row?.case_id && row?.case_data?.caseId === row.case_id)
    : [];
}

function writeLocalCase(userId: string, context: LegalCaseContext): LegalCaseRecord[] {
  const rows = readLocalCases(userId);
  const now = new Date().toISOString();
  const next: LegalCaseRecord = {
    case_id: context.caseId,
    case_data: context,
    created_at: rows.find((row) => row.case_id === context.caseId)?.created_at || now,
    updated_at: now,
  };
  const updated = [next, ...rows.filter((row) => row.case_id !== context.caseId)].slice(0, 100);
  persistentStorage.setJSON(localKey(userId), updated);
  return updated;
}

export async function listLegalCases(userId: string): Promise<{ cases: LegalCaseRecord[]; cloudAvailable: boolean }> {
  return { cases: readLocalCases(userId), cloudAvailable: false };
}

export async function saveLegalCase(userId: string, context: LegalCaseContext): Promise<{ cases: LegalCaseRecord[]; cloudSaved: boolean }> {
  return { cases: writeLocalCase(userId, context), cloudSaved: false };
}

export async function deleteLegalCase(userId: string, caseId: string): Promise<{ cases: LegalCaseRecord[]; cloudDeleted: boolean }> {
  const cases = readLocalCases(userId).filter((row) => row.case_id !== caseId);
  persistentStorage.setJSON(localKey(userId), cases);
  return { cases, cloudDeleted: false };
}

export function getLocalLegalCases(userId: string): LegalCaseRecord[] {
  return readLocalCases(userId);
}
