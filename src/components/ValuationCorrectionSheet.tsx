/**
 * WorthBase (家底) - Valuation Correction Sheet (REQ-3.2)
 *
 * 手动估值修正：当折旧预测偏离二手市场行情时，用户在这里
 * 1. 修正当前估值（写入估值历史，折旧预测以修正值为锚点重新计算）；
 * 2. 可选设置自定义年折旧率（覆盖策略曲线，预测改为指数衰减）。
 *
 * 顶部对照展示「策略预测当前值 vs 当前估值」的偏离额与偏离比例，
 * 让用户先看清差距再决定怎么修。
 */

import { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAppTheme, formatCurrency } from '@/utils/format';
import { AppBottomSheet } from '@/components/ui/BottomSheet';
import { AppButton } from '@/components/ui/Button';
import { AppChip } from '@/components/ui/Chip';
import { AppTextInput } from '@/components/ui/TextInput';
import { useToast } from '@/hooks/useToast';
import { radius } from '@/theme/tokens';
import type { Asset } from '@/types/models';

/** 年折旧率预设（小数，1 = 100%/年） */
export const RATE_PRESETS: { label: string; value: number }[] = [
  { label: '5%/年', value: 0.05 },
  { label: '10%/年', value: 0.1 },
  { label: '15%/年', value: 0.15 },
  { label: '20%/年', value: 0.2 },
];

type RateMode = 'strategy' | 'preset' | 'custom';

export function ValuationCorrectionSheet({
  visible,
  asset,
  strategyValue,
  anchorValue,
  onClose,
  onSaved,
}: {
  visible: boolean;
  asset: Asset | null;
  /** 策略推算的当前价值（用于展示偏离） */
  strategyValue: number;
  /** 当前锚点估值（最新手动估值 / currentValuation） */
  anchorValue: number;
  onClose: () => void;
  /** 保存回调：修正估值 + 自定义年折旧率（null = 跟随折旧策略） */
  onSaved: (valuation: number, annualDepreciationRate: number | null) => Promise<void>;
}) {
  const theme = useAppTheme();
  const toast = useToast();

  const [valuationInput, setValuationInput] = useState('');
  const [rateMode, setRateMode] = useState<RateMode>('strategy');
  const [ratePreset, setRatePreset] = useState<number | null>(null);
  const [customRateInput, setCustomRateInput] = useState('');
  const [saving, setSaving] = useState(false);

  // 打开时预填：当前估值 + 已有的自定义折旧率
  const assetId = asset?.id;
  const currentValue = asset?.currentValuation;
  const currentRate = asset?.annualDepreciationRate;
  useEffect(() => {
    if (!visible || !assetId) return;
    setValuationInput(String(currentValue ?? anchorValue));
    if (currentRate !== null && currentRate !== undefined && currentRate > 0 && currentRate < 1) {
      const preset = RATE_PRESETS.find((p) => Math.abs(p.value - currentRate) < 1e-9);
      if (preset) {
        setRateMode('preset');
        setRatePreset(preset.value);
      } else {
        setRateMode('custom');
        setCustomRateInput(String(Math.round(currentRate * 1000) / 10));
      }
    } else {
      setRateMode('strategy');
      setRatePreset(null);
      setCustomRateInput('');
    }
    setSaving(false);
  }, [visible, assetId, currentValue, currentRate, anchorValue]);

  const deviation = anchorValue - strategyValue;
  const deviationPct =
    strategyValue > 0 ? (deviation / strategyValue) * 100 : null;

  const handleSave = async () => {
    if (!asset) return;
    const valuation = parseFloat(valuationInput);
    if (isNaN(valuation) || valuation < 0) {
      toast.show('请输入有效的估值金额', 'error');
      return;
    }

    // 解析年折旧率：预设 / 自定义 / 跟随策略（null）
    let rate: number | null = null;
    if (rateMode === 'preset') {
      rate = ratePreset;
    } else if (rateMode === 'custom') {
      const pct = parseFloat(customRateInput);
      if (isNaN(pct) || pct <= 0 || pct >= 100) {
        toast.show('年折旧率需在 0 ~ 100 之间', 'error');
        return;
      }
      rate = pct / 100;
    }

    try {
      setSaving(true);
      await onSaved(valuation, rate);
      onClose();
    } catch (err) {
      toast.show(`保存失败: ${(err as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <AppBottomSheet visible={visible} onClose={onClose} snapPoints={['55%', '85%']}>
      <Text style={[styles.title, { color: theme.colors.onSurface }]}>手动修正估值</Text>
      <Text style={[styles.subtitle, { color: theme.colors.onSurfaceVariant }]}>
        {asset?.name ?? ''}
      </Text>

      {/* 预测 vs 当前估值 对照 */}
      <View style={[styles.compareCard, { backgroundColor: theme.colors.surfaceVariant }]}>
        <View style={styles.compareRow}>
          <Text style={[styles.compareLabel, { color: theme.colors.onSurfaceVariant }]}>
            策略预测当前值
          </Text>
          <Text style={[styles.compareValue, { color: theme.colors.onSurface }]}>
            {formatCurrency(strategyValue)}
          </Text>
        </View>
        <View style={styles.compareRow}>
          <Text style={[styles.compareLabel, { color: theme.colors.onSurfaceVariant }]}>
            当前估值
          </Text>
          <Text style={[styles.compareValue, { color: theme.colors.onSurface }]}>
            {formatCurrency(anchorValue)}
          </Text>
        </View>
        <View style={[styles.compareRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.outline, paddingTop: 8 }]}>
          <Text style={[styles.compareLabel, { color: theme.colors.onSurfaceVariant }]}>
            偏离
          </Text>
          <Text
            style={[
              styles.compareValue,
              { color: deviation >= 0 ? theme.colors.success : theme.colors.error },
            ]}
          >
            {deviation >= 0 ? '+' : '-'}{formatCurrency(Math.abs(deviation))}
            {deviationPct !== null ? `（${deviationPct >= 0 ? '+' : '-'}${Math.abs(deviationPct).toFixed(1)}%）` : ''}
          </Text>
        </View>
      </View>

      {/* 修正估值 */}
      <AppTextInput
        bottomSheet
        label="修正后的当前估值（按二手行情）"
        value={valuationInput}
        onChangeText={setValuationInput}
        keyboardType="decimal-pad"
      />

      {/* 折旧率参数（可选） */}
      <Text style={[styles.rateTitle, { color: theme.colors.onSurface }]}>
        年折旧率（可选，用于预测）
      </Text>
      <View style={styles.chipRow}>
        <AppChip
          label="跟随折旧策略"
          selected={rateMode === 'strategy'}
          onPress={() => { setRateMode('strategy'); setRatePreset(null); }}
          compact
        />
        {RATE_PRESETS.map((preset) => (
          <AppChip
            key={preset.value}
            label={preset.label}
            selected={rateMode === 'preset' && ratePreset === preset.value}
            onPress={() => { setRateMode('preset'); setRatePreset(preset.value); }}
            compact
          />
        ))}
        <AppChip
          label="自定义"
          selected={rateMode === 'custom'}
          onPress={() => setRateMode('custom')}
          compact
        />
      </View>
      {rateMode === 'custom' && (
        <AppTextInput
          bottomSheet
          label="年折旧率（%，如 12 = 每年贬值 12%）"
          value={customRateInput}
          onChangeText={setCustomRateInput}
          keyboardType="decimal-pad"
          placeholder="12"
        />
      )}
      <Text style={[styles.hint, { color: theme.colors.tertiary }]}>
        修正后，折旧预测会以新估值为起点重新计算；设置折旧率后预测按该速率衰减。
      </Text>

      <View style={styles.actions}>
        <AppButton title="取消" variant="text" onPress={onClose} style={{ flex: 1 }} />
        <AppButton
          title="保存修正"
          variant="primary"
          onPress={handleSave}
          loading={saving}
          style={{ flex: 1 }}
        />
      </View>
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', marginBottom: 4 },
  subtitle: { fontSize: 14, marginBottom: 12 },
  compareCard: { borderRadius: radius.md, padding: 12, marginBottom: 12 },
  compareRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
  },
  compareLabel: { fontSize: 13 },
  compareValue: { fontSize: 14, fontWeight: '600' },
  rateTitle: { fontSize: 14, fontWeight: '600', marginTop: 12, marginBottom: 8 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 4 },
  hint: { fontSize: 12, marginTop: 8, lineHeight: 16 },
  actions: { flexDirection: 'row', gap: 12, marginTop: 16 },
});
