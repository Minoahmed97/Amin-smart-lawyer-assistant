import React, { useEffect, useRef, useState } from 'react';
import * as mammoth from 'mammoth';
import JSZip from 'jszip';
import { Bold, Italic, AlignRight, AlignCenter, AlignJustify, List, ListOrdered, FileUp, FilePlus2, Download, Sparkles, Paperclip, X, Loader2, Heading2, Undo2, Redo2, ArrowRight } from 'lucide-react';
import { editLegalDocumentWithGemini } from '../services/aiService.ts';
import { exportEditorSnapshotToWord } from '../utils/exportHelper.ts';
import { getLegalDocTemplate, getLegalDocTemplates, saveLegalDocTemplate, type LegalDocTemplate } from '../utils/legalTemplateService.ts';

interface SmartDocumentEditorProps {
  userId: string;
  theme: 'warm-light' | 'dark';
  initialDocument: { content: string; title: string; revision: number };
  onOpenDrafting?: () => void;
  onOpenVault?: () => void;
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
  con¶»§q«^