/**
 * WorthBase (家底) - Depreciation Forecast Card (REQ-3.1)
 *
 * 资产详情页的「折旧预测与出售窗口」区块：
 * - 按资产折旧策略（或自定义年折旧率）预测未来 24 个月的资产价值；
 * - 外推累计持有成本，双曲线对照；
 * - 给出出售窗口建议（价值悬崖 / 成本反超两个「卖晚了」信号）；
 * - 入口按钮打开 ValuationCorrectionSheet 手动修正估值（REQ-3.2）。
 */

import { useEffect, useState } from 'react';
import { View, Text, StyleSheet, Dimensions } from 'react-native';
import { LineChart } from 'react-native-chart-kit';
import { useAppTheme, formatCurrency } from '@/utils/format';
import { ValuationRepository } from '@/db/valuation-repository';
import {
  DepreciationForecastCalculator,
} from '@/engine/DepreciationForecastCalculator';
import { ValuationCorrectionSheet } from './ValuationCorrectionSheet';
import { AppButton } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { useAssetStore } from '@/stores/asset-store';
import { useToast } from '@/hooks/useToast';
import { radius } from '@/theme/tokens';
import type { Asset, DepreciationForecast, HoldingCostResult } from '@/types/models';

const screenWidth = Dimensions.get('window').width;

export function DepreciationForecastCard({
  asset,
  holdingCost,
  currencySymbol = '¥',
  onChanged,
}: {
  asset: Asset;
  holdingCost: HoldingCostResult | null;
  currencySymbol?: string;
  /** 修正估值保存后回调（父组件刷新数据） */
  onChanged: () => void;
}) {
  const theme = useAppTheme();
  const { correctValuation } = useAssetStore();
  const toast = useToast();

  const [latestValuation, setLatestValuation] = useState<number | null>(null);
  const [forecast, setForecast] = useState<DepreciationForecast | null>(null);
  const [showCorrection, setShowCorrection] = useState(false);

  // 读取最新手动估值（预测锚点）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const latest = await ValuationRepository.getLatestByAsset(asset.id);
      if (!cancelled) setLatestValuation(latest?.valuation ?? null);
    })();
    return () => { cancelled = true; };
  }, [asset.id, asset.currentValuation, asset.annualDepreciationRate]);

  // 纯同步计算预测（持有成本由父组件算好注入）
  useEffect(() => {
    setForecast(
      DepreciationForecastCalculator.computeForecast({
        asset,
        latestValuation,
        monthlyCost: holdingCost?.monthlyTotal ?? 0,
        accumulatedCost: holdingCost?.accumulatedTotal ?? 0,
      })
    );
  }, [asset, latestValuation, holdingCost]);

  if (!forecast) return null;

  const { model, anchorValue, strategyValue, points, sellWindow } = forecast;

  const handleSaved = async (valuation: number, rate: number | null) => {
    try {
      await correctValuation(asset.id, valuation, rate);
      toast.show('估值已修正，预测已按新估值更新', 'success');
      onChanged();
    } catch (err) {
      toast.show(`保存失败: ${(err as Error).message}`, 'error');
    }
  };

  // 图表数据：只取有数值的点；标签每 6 个月标一次
  const chartablePoints = points.filter((p) => p.projectedValue !== null);
  const labelStep = Math.max(1, Math.floor(forecast.horizonMonths / 4));
  const chartData = {
    labels: chartablePoints.map((p) =>
      p.monthOffset % labelStep === 0 ? `${p.monthOffset}月` : ''
    ),
    datasets: [
      {
        data: chartablePoints.map((p) => p.projectedValue as number),
        color: () => theme.colors.primary,
        strokeWidth: 2,
      },
      {
        data: chartablePoints.map((p) => p.cumulativeCost),
        color: () => theme.colors.warning,
        strokeWidth: 2,
      },
    ],
    legend: ['预测价值', '累计持有成本'],
  };

  const futureAt = (offset: number) => {
    const point = points.find((p) => p.monthOffset === offset);
    return point && point.projectedValue !== null
      ? formatCurrency(point.projectedValue, currencySymbol)
      : null;
  };

  const deviation = anchorValue - strategyValue;
  const showDeviation = strategyValue > 0 && Math.abs(deviation) >= 0.01;

  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: theme.colors.onSurface }]}>
        折旧预测与出售窗口
      </Text>

      {/* 出售窗口建议横幅 */}
      {sellWindow.kind === 'sell-by' ? (
        <View style={[styles.adviceCard, { backgroundColor: theme.colors.warning + '26' }]}>
          <Icon name="TrendingDown" size={20} color="warning" />
          <View style={{ flex: 1 }}>
            <Text style={[styles.adviceTitle, { color: theme.colors.warning }]}>
              {sellWindow.windowEnd === null
                ? '建议尽快出售'
                : sellWindow.windowEnd === 0
                  ? '建议尽快出售（已到窗口末端）'
                  : `建议在 ${sellWindow.windowEnd} 个月内出售`}
            </Text>
            <Text style={[styles.adviceSub, { color: theme.colors.onSurfaceVariant }]}>
              {sellWindow.cliffMonth !== null
                ? `预计第 ${sellWindow.cliffMonth} 个月价值跌破当前估值的 30%`
                : '预测期内价值持续下跌'}
              {sellWindow.costOverValueMonth !== null
                ? `；第 ${sellWindow.costOverValueMonth} 个月起累计持有成本超过剩余价值`
                : ''}
            </Text>
          </View>
        </View>
      ) : sellWindow.kind === 'no-pressure' ? (
        <View style={[styles.adviceCard, { backgroundColor: theme.colors.success + '26' }]}>
          <Icon name="CheckCircle" size={20} color="success" />
          <View style={{ flex: 1 }}>
            <Text style={[styles.adviceTitle, { color: theme.colors.success }]}>
              价值稳定，无出售压力
            </Text>
            <Text style={[styles.adviceSub, { color: theme.colors.onSurfaceVariant }]}>
              按当前设置该资产不贬值
              {sellWindow.costOverValueMonth !== null
                ? `；但第 ${sellWindow.costOverValueMonth} 个月起累计持有成本将超过价值`
                : ''}
            </Text>
          </View>
        </View>
      ) : (
        <View style={[styles.adviceCard, { backgroundColor: theme.colors.surfaceVariant }]}>
          <Icon name="Info" size={20} color="onSurfaceVariant" />
          <View style={{ flex: 1 }}>
            <Text style={[styles.adviceTitle, { color: theme.colors.onSurface }]}>
              该折旧方式不定义价值曲线
            </Text>
            <Text style={[styles.adviceSub, { color: theme.colors.onSurfaceVariant }]}>
              设置年折旧率或手动修正估值后，即可预测未来价值与出售窗口
            </Text>
          </View>
        </View>
      )}

      {/* 双曲线图 */}
      {model !== 'unavailable' && chartablePoints.length >= 2 ? (
        <LineChart
          data={chartData}
          width={screenWidth - 112}
          height={170}
          chartConfig={{
            backgroundColor: theme.colors.surface,
            backgroundGradientFrom: theme.colors.surface,
            backgroundGradientTo: theme.colors.surface,
            decimalPlaces: 0,
            color: () => theme.colors.primary,
            labelColor: () => theme.colors.onSurfaceVariant,
            propsForDots: { r: '2', strokeWidth: '1' },
          }}
          bezier
          style={styles.chart}
        />
      ) : null}

      {/* 摘要行 */}
      <View style={[styles.summaryCard, { backgroundColor: theme.colors.surfaceVariant }]}>
        <Row label="当前估值" value={formatCurrency(anchorValue, currencySymbol)} theme={theme} />
        {showDeviation ? (
          <Row
            label="与策略预测偏离"
            value={`${deviation >= 0 ? '+' : '-'}${formatCurrency(Math.abs(deviation), currencySymbol)}`}
            theme={theme}
            valueColor={deviation >= 0 ? theme.colors.success : theme.colors.error}
          />
        ) : null}
        {model !== 'unavailable' && futureAt(12) !== null ? (
          <Row
            label="12 个月后预测"
            value={futureAt(12) ?? '--'}
            theme={theme}
            valueColor={theme.colors.primary}
          />
        ) : null}
        <Row
          label="出售窗口"
          value={
            sellWindow.kind === 'sell-by'
              ? sellWindow.windowEnd === null
                ? '尽快（预测期内持续贬值）'
                : sellWindow.windowEnd === 0
                  ? '现在'
                  : `现在 ~ 第 ${sellWindow.windowEnd} 个月`
              : sellWindow.kind === 'no-pressure'
                ? '无特定窗口'
                : '需先设置折旧率或修正估值'
          }
          theme={theme}
        />
        {sellWindow.costOverValueMonth !== null && sellWindow.kind !== 'sell-by' ? (
          <Row
            label="成本反超"
            value={`第 ${sellWindow.costOverValueMonth} 个月后`}
            theme={theme}
            valueColor={theme.colors.error}
          />
        ) : null}
      </View>

      {/* 修正估值入口（REQ-3.2） */}
      <AppButton
        title="手动修正估值"
        variant="secondary"
        icon="Pencil"
        compact
        onPress={() => setShowCorrection(true)}
        style={{ alignSelf: 'flex-start', marginTop: 8 }}
      />

      <ValuationCorrectionSheet
        visible={showCorrection}
        asset={asset}
        strategyValue={strategyValue}
        anchorValue={anchorValue}
        onClose={() => setShowCorrection(false)}
        onSaved={handleSaved}
      />
    </View>
  );
}

function Row({ label, value, theme, valueColor }: { label: string; value: string; theme: any; valueColor?: string }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, { color: theme.colors.onSurfaceVariant }]}>{label}</Text>
      <Text style={[styles.rowValue, { color: valueColor || theme.colors.onSurface }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginBottom: 20 },
  sectionTitle: { fontSize: 16, fontWeight: '700', marginBottom: 8 },
  adviceCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    borderRadius: radius.md,
    padding: 12,
    marginBottom: 10,
  },
  adviceTitle: { fontSize: 14, fontWeight: '700', marginBottom: 2 },
  adviceSub: { fontSize: 12, lineHeight: 16 },
  chart: { borderRadius: 8, marginBottom: 10 },
  summaryCard: { borderRadius: radius.md, padding: 12 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5 },
  rowLabel: { fontSize: 13 },
  rowValue: { fontSize: 13, fontWeight: '600' },
});
