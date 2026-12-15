import React, { useState, useEffect } from 'react';
import { Header } from './Header.tsx';
import { DraftingView } from './DraftingView.tsx';
import { DeconstructView } from './DeconstructView.tsx';
import { SmartDocumentEditor } from './SmartDocumentEditor.tsx';
import { DefensesCodexView } from './DefensesCodexView.tsx';
import { LegalVaultView } from './LegalVaultView.tsx';
import { CommunityWallView } from './CommunityWallView.tsx';
import { BroadcastBanner } from './BroadcastBanner.tsx';
import { AdminApiModal } from './AdminApiModal.tsx';
import { DraftingFormData, LegalCaseContext, LegalCaseResult, DeconstructionDraftingTransfer } from '../types.ts';
import { listLegalCases, saveLegalCase, deleteLegalCase, LegalCaseRecord } from '../services/legalCaseService.ts';
import { getAllLawModels } from '../utils/legalVaultService.ts';
import { UserRole } from '../utils/deviceFingerprint.ts';
import { persistentStorage } from '../utils/persistentStorage.ts';
import { initAnalyticsTracking, stopAnalyticsTracking, recordAnalyticsEvent } from '../services/analyticsService.ts';
import { Scale, Shield, FolderArchive, AlertTriangle, Megaphone, Save, Trash2 } from 'lucide-react';

interface MainAppProps {
  user: any;
  onLogout: () => void;
}

export const MainApp: React.FC<MainAppProps> = ({ user, onLogout }) => {
  // This application is intentionally lawyer-only. There is no litigant/client role.
  const userRole: UserRole = 'lawyer';

  // Theme Management (Executive Dark Judicia¶»§q«^