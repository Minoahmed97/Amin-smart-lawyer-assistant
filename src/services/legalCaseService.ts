import { LegalCaseContext } from '../types.ts';
import { persistentStorage } from '../utils/persistentStorage.ts';
import {
  deleteLocalLegalCaseRecord,
  listLocalLegalCaseRecords,
  saveLocalLegalCaseRecord,
  type LocalLegalCaseRecord,
} from '../utils/legalCaseStorage.ts';

export interface LegalCaseRecord {
  case_id: string;
  case_data: LegalCaseContext;
  created_at?: string;
  updated_at?: string;
}

const safeUserKey = (userId: string) => String(userId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
const legacyCasesKey = (userId: string) => `amin_legal_case_files_${safeUserKey(userId)}`;
const legacyTombstoneKey = (userId: string) => `amin_deleted_legal_cases_${safeUserKey(userId)}`;
const migrations = new Map<string, Promise<void>>();

function validCaseRecord(row: any): row is LegalCaseRecord {
  return Boolean(row?.case_id && row?.case_data?.caseId === row.case_id);
}

async function migrateLegacyCases(userId: string): Promise<void> {
  if (!userId) return;
  const existingMigration = migrations.get(userId);
  if (existingMigration) return existingMigration;

  const migration = (async () => {
    const oldRows = persistentStorage.getJSON<LegalCaseRecord[]>(legacyCasesKey(userId), []);
    const deletedIds = persistentStorage.getJSON<string[]>(legacyTombstoneKey(userId), []);
    const deleted = new Set(Array.isArray(deletedIds) ? deletedIds : []);
    if (!Array.isArray(oldRows) || oldRows.length === 0) return;

    // Keep the complete legacy payload if any non-deleted row is malformed.
    // Silently dropping the old key here could permanently discard recoverable case data.
    const hasUnrecognizedRows = oldRows.some((row) => !validCaseRecord(row) || !deleted.has(row?.case_id) && !row?.case_id);
    if (hasUnrecognizedRows) {
      console.warn('Legacy legal-case migration paused: malformed rows were preserved in local storage.');
      return;
    }

    const currentRows = await listLocalLegalCaseRecords(userId);
    const currentById = new Map(currentRows.map((row) => [row.case_id, row]));
    for (const oldRow of oldRows) {
      if (!validCaseRecord(oldRow) || deleted.has(oldRow.case_id)) continue;
      const current = currentById.get(oldRow.case_id);
      const oldTime = Date.parse(oldRow.updated_at || '') || 0;
      const currentTime = Date.parse(current?.updated_at || '') || 0;
      if (!current || oldTime > currentTime) {
        const migrated: LocalLegalCaseRecord = {
          userId,
          case_id: oldRow.case_id,
          case_data: oldRow.case_data,
          created_at: oldRow.created_at,
          updated_at: oldRow.updated_at || new Date().toISOString(),
        };
        await saveLocalLegalCaseRecord(migrated);
      }
    }

    // Remove the old copy only after every valid record has been committed to IndexedDB.
    persistentStorage.removeItem(legacyCasesKey(userId));
  })();

  migrations.set(userId, migration);
  try {
    await migration;
  } finally {
    migrations.delete(userId);
  }
}

export async function listLegalCases(userId: string): Promise<{ cases: LegalCaseRecord[]; localAvailable: boolean }> {
  await migrateLegacyCases(userId);
  const rows = await listLocalLegalCaseRecords(userId);
  return {
    cases: rows.map(({ case_id, case_data, created_at, updated_at }) => ({ case_id, case_data, created_at, updated_at })),
    localAvailable: true,
  };
}

export async function saveLegalCase(userId: string, context: LegalCaseContext): Promise<{ cases: LegalCaseRecord[]; localSaved: boolean }> {
  if (!context?.caseId) throw new Error('معرّف ملف القضية غير موجود.');
  await migrateLegacyCases(userId);
  const existing = (await listLocalLegalCaseRecords(userId)).find((row) => row.case_id === context.caseId);
  const now = new Date().toISOString();
  await saveLocalLegalCaseRecord({
    userId,
    case_id: context.caseId,
    case_data: context,
    created_at: existing?.created_at || now,
    updated_at: now,
  });
  const { cases } = await listLegalCases(userId);
  return { cases, localSaved: true };
}

export async function deleteLegalCase(userId: string, caseId: string): Promise<{ cases: LegalCaseRecord[]; localDeleted: boolean }> {
  await migrateLegacyCases(userId);
  await deleteLocalLegalCaseRecord(userId, caseId);
  const { cases } = await listLegalCases(userId);
  return { cases, localDeleted: true };
}

export async function getLocalLegalCases(userId: string): Promise<LegalCaseRecord[]> {
  await migrateLegacyCases(userId);
  const rows = await listLocalLegalCaseRecords(userId);
  return rows.map(({ case_id, case_data, created_at, updated_at }) => ({ case_id, case_data, created_at, updated_at }));
}
