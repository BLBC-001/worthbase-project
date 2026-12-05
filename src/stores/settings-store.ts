/**
 * WorthBase (家底) - Settings Store (Zustand)
 * State: theme, darkMode, baseCurrency, netWorthGoal, appLock
 * Actions: update, loadSettings
 *
 * `currencySymbol` 是基准货币派生的只读字段（单一数据源是 baseCurrency），
 * 组件里 `const { currencySymbol } = useSettingsStore()` 继续可用，无需改动。
 */

import { create } from 'zustand';
import { SettingsRepository } from '@/db/settings-repository';
import type { AppSettings } from '@/types/models';
import { DEFAULT_SETTINGS } from '@/types/models';
import { currencySymbolFor } from '@/types/currencies';

interface SettingsStore extends AppSettings {
  /** 基准货币派生的显示符号 */
  currencySymbol: string;
  isLoading: boolean;
  loadSettings: () => Promise<void>;
  update: (updates: Partial<AppSettings>) => Promise<void>;
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  ...DEFAULT_SETTINGS,
  currencySymbol: currencySymbolFor(DEFAULT_SETTINGS.baseCurrency),
  isLoading: false,

  loadSettings: async () => {
    set({ isLoading: true });
    const settings = await SettingsRepository.loadAll();
    set({
      ...settings,
      currencySymbol: currencySymbolFor(settings.baseCurrency),
      isLoading: false,
    });
  },

  update: async (updates) => {
    const current = get();
    const newSettings: AppSettings = { ...current, ...updates };
    await SettingsRepository.saveAll(newSettings);
    set({
      ...updates,
      currencySymbol: currencySymbolFor(newSettings.baseCurrency),
    });
  },
}));
