import { PlatformPackage } from '../types.ts';
import {
  consumeTrialAction,
  addDeviceCredits,
  setDeviceCreditsAbsolute,
} from './deviceFingerprint.ts';
import { persistentStorage } from './persistentStorage.ts';
import { consumeOperation } from '../services/authService.ts';

const PACKAGES_STORAGE_KEY = 'judicial_managed_packages_v3';
const RECHARGE_HISTORY_KEY = 'judicial_recharge_history_v3';

export const DEFAULT_PACKAGES: PlatformPackage[] = [
  {
    id: 'pkg_15',
    name: 'باقة 15 عملية قضائية',
    credits: 15,
    price: '225 جنيه',
    numericPrice: 225,
    badge: 'أساسية',
    description: '15 عملية قضائية — 15 جنيه للعملية الواحدة.',
    features: ['15 عملية قضائية', 'رفع وتحليل المستندات', 'البث المباشر للإجابة'],
    enabled: true,
  },
  {
    id: 'pkg_30',
    name: 'باقة 30 عملية قضائية',
    credits: 30,
    price: '450 جنيه',
    numericPrice: 450,
    badge: 'الأكثر طلباً',
    popular: true,
    description: '30 عملية قضائية — 15 جنيه للعملية الواحدة.',
    features: ['30 عملية قضائية', 'رفع وتحليل المستندات', 'البث المباشر للإجابة'],
    enabled: true,
  },
  {
    id: 'pkg_60',
    name: 'باقة 60 عملية قضائية',
    credits: 60,
    price: '900 جنيه',
    numericPrice: 900,
    badge: 'مكاتب',
    description: '60 ض��q�^