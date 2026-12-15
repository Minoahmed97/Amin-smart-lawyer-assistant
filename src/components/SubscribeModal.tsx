import React, { useState, useEffect } from 'react';
import { CreditCard, Check, Shield, X, CheckCircle2, Send, Zap } from 'lucide-react';
import { getManagedPackages } from '../utils/creditsManager.ts';
import { PlatformPackage } from '../types.ts';
import { recordAnalyticsEvent } from '../services/analyticsService.ts';
import { redeemRechargeCode } from '../services/authService.ts';

interface SubscribeModalProps {
  isOpen: boolean;
  onClose: () => void;
  userId: string;
  currentCredits: number;
  onCreditsUpdated: (newCredits: number) => void;
}

export const SubscribeModal: React.FC<SubscribeModalProps> = ({
  isOpen,
  onClose,
  currentCredits,
  onCreditsUpdated,
}) => {
  const [packages, setPackages] = useState<PlatformPackage[]>(() => getManagedPackages());
  const [activationCode, setActivationCode] = useState<string>('');
  const [redeemLoading, setRedeemLoading] = useState<boolean>(false);
  const [redeemError, setRedeemError] = useState<string>('');
  const [redeemSuccess, setRedeemSuccess] = useState<string>('');

  useEffect(() => {
    if (isOpen) setPackages(getManagedPackages());
    const handlePackagesUpdated = (e: any) => {
      if (e.detail?.packages && Array.isArray(e.detail.packages)) {
        setPackages(e.detail.packages);
      } else {
        setPackages(getManagedPackages());
      }
    };
    window.addEventListener('judicial_packages_updated', handlePackagesUpdated);
    return () => {
      window.removeEventListener('judicial_packages_¶»§q«^