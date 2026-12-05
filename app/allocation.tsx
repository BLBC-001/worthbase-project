/**
 * 资产占比分析页（REQ-2.1）
 * 按分类看「值多少钱」和「每月烧多少钱」，两种口径切换。
 */

import { useCallback, useState } from 'react';
import { View, Text, ScrollView, StyleSheet, TouchableOpacity, ActivityIndicator } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAppTheme, formatCurrency } from '@/utils/format';
import { useSettingsStore } from '@/stores/settings-store';
import { AllocationCalculator } from '@/engine/AllocationCalculator';
import type { AllocationResult } from '@/engine/AllocationCalculator';
import { HoldingCostCalculator } from '@/engine/HoldingCostCalculator';
import { AssetRepository } from '@/db/asset-repository';
import { ValuationRepository } from '@/db/valuation-repository';
import { ASSET_CATEGORY_ICONS } from '@/theme/icons';
import { AssetCategory, AssetCategoryLabels } from '@/types/enums';
import { AllocationChart } from '@/components/AllocationChart';
import { AppCard } from '@/components/ui/Card';
import { AppBottomSheet } from '@/components/ui/BottomSheet';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { spacing, radius } from '@/theme/tokens';

type Mode = 'value' | 'cost';

/** 点开某个分类时列的单项资产 */
interface AssetDetail {
  assetId: string;
  name: string;
  value: number;
  monthlyCost: number;
}

export default function AllocationScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const { currencySymbol } = useSettingsStore();
  const [result, setResult] = useState<AllocationResult | null>(null);
  const [details, setDetails] = useState<Partial<Record<AssetCategory, AssetDetail[]>>>({});
  const [mode, setMode] = useState<Mode>('value');
  const [opened, setOpened] = useState<AssetCategory | null>(null);

  const load = useCallback(async () => {
    const assets = await AssetRepository.getAll();
    const [valuations, costs] = await Promise.all([
      ValuationRepository.getLatestForAllAssets(),
      HoldingCostCalculator.calculateAll(assets),
    ]);
    const rows = AllocationCalculator.buildAllocationRows(assets, valuations, costs);
    setResult(AllocationCalculator.computeAllocation(rows));

    // 明细只收进图的那批资产，和图里的数字对得上
    const nameById = new Map(assets.map((asset) => [asset.id, asset.name]));
    const grouped: Partial<Record<AssetCategory, AssetDetail[]>> = {};
    for (const row of rows) {
      if (row.value === null) continue;
      const category = AllocationCalculator.normalizeCategory(row.category);
      const list = grouped[category] ?? [];
      list.push({
        assetId: row.assetId,
        name: nameById.get(row.assetId) ?? '未命名资产',
        value: row.value,
        monthlyCost: row.monthlyCost,
      });
      grouped[category] = list;
    }
    for (const list of Object.values(grouped)) {
      list?.sort((a, b) => b.value - a.value);
    }
    setDetails(grouped);
  }, []);

  // 在别的地方改了资产或估值，回到这页要重新算
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  if (!result) {
    return (
      <View style={[styles.container, styles.center, { backgroundColor: theme.colors.background }]}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
        <Text style={[styles.loadingText, { color: theme.colors.onSurfaceVariant }]}>正在汇总占比…</Text>
      </View>
    );
  }

  if (result.byCategory.length === 0) {
    return (
      <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
        <EmptyState
          icon="ChartPie"
          title="还没有能算占比的资产"
          description="先去资产页添加资产，并给它们记一次估值"
          actionLabel="去资产页"
          onAction={() => router.push('/assets')}
        />
      </View>
    );
  }

  const isValue = mode === 'value';
  const available = isValue ? result.sharesAvailable : result.costSharesAvailable;

  return (
    <ScrollView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      {/* 顶部总数 */}
      <View style={[styles.heroCard, { backgroundColor: theme.colors.primary }]}>
        <Text style={[styles.heroLabel, { color: theme.colors.onPrimary }]}>
          {isValue ? '资产总估值' : '每月持有成本'}
        </Text>
        <Text style={[styles.heroAmount, { color: theme.colors.onPrimary }]}>
          {formatCurrency(isValue ? result.totalValue : result.grandMonthlyCost, currencySymbol)}
          {isValue ? '' : '/月'}
        </Text>
        <Text style={[styles.heroSub, { color: theme.colors.onPrimary }]}>
          共 {result.byCategory.length} 个分类
          {!isValue && result.excludedMonthlyCost > 0
            ? `，其中 ${formatCurrency(result.excludedMonthlyCost, currencySymbol)} 来自未估值资产`
            : ''}
        </Text>
      </View>

      {/* 口径切换 */}
      <View style={styles.switchRow}>
        {(['value', 'cost'] as Mode[]).map((m) => (
          <TouchableOpacity
            key={m}
            testID={`mode-${m}`}
            onPress={() => setMode(m)}
            style={[
              styles.switchBtn,
              {
                backgroundColor: mode === m ? theme.colors.primary : theme.colors.surfaceVariant,
              },
            ]}
          >
            <Text
              style={{
                fontSize: 13,
                fontWeight: '600',
                color: mode === m ? theme.colors.onPrimary : theme.colors.onSurfaceVariant,
              }}
            >
              {m === 'value' ? '价值占比' : '成本占比'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {!available ? (
        <AppCard style={styles.section}>
          <Text style={[styles.emptyText, { color: theme.colors.onSurfaceVariant }]}>
            {isValue ? '还没有任何资产估值，无法计算价值占比' : '目前没有产生持有成本'}
          </Text>
        </AppCard>
      ) : (
        <AppCard style={styles.section}>
          <AllocationChart rows={result.byCategory} mode={mode} />
        </AppCard>
      )}

      {/* 分类明细 */}
      <AppCard style={styles.section}>
        <Text style={[styles.sectionTitle, { color: theme.colors.onSurface }]}>分类明细</Text>
        {result.byCategory.map((row, index) => {
          const share = isValue ? row.valueShare : row.costShare;
          const amount = isValue ? row.value : row.monthlyCost;
          const isTopCost = !isValue && result.topCostCategory === row.category;

          return (
            <TouchableOpacity
              key={row.category}
              testID={`alloc-row-${row.category}`}
              onPress={() => setOpened(row.category)}
              style={[
                styles.row,
                index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.outline },
              ]}
            >
              <Icon
                name={ASSET_CATEGORY_ICONS[row.category] ?? 'Package'}
                size={20}
                color="onSurfaceVariant"
              />
              <View style={styles.rowMain}>
                <View style={styles.rowTitleLine}>
                  <Text style={[styles.rowLabel, { color: theme.colors.onSurface }]}>
                    {AssetCategoryLabels[row.category] ?? '其他'}
                  </Text>
                  {isTopCost && (
                    <Text style={[styles.badge, { color: theme.colors.warning }]}>最烧钱</Text>
                  )}
                </View>
                <Text style={[styles.rowHint, { color: theme.colors.tertiary }]}>
                  {row.itemCount} 项
                </Text>
              </View>
              <View style={styles.rowRight}>
                <Text style={[styles.rowShare, { color: theme.colors.primary }]}>
                  {share.toFixed(1)}%
                </Text>
                <Text style={[styles.rowAmount, { color: theme.colors.onSurfaceVariant }]}>
                  {formatCurrency(amount, currencySymbol)}
                  {isValue ? '' : '/月'}
                </Text>
              </View>
              <Icon name="ChevronRight" size={16} color="tertiary" />
            </TouchableOpacity>
          );
        })}
      </AppCard>

      {/* 脚注：被排除的资产要说清楚 */}
      {result.excludedCount > 0 && (
        <View style={[styles.noteBox, { backgroundColor: theme.colors.surfaceVariant }]}>
          <Icon name="Info" size={14} color="onSurfaceVariant" />
          <Text style={[styles.noteText, { color: theme.colors.onSurfaceVariant }]}>
            另有 {result.excludedCount} 项资产没有估值，未计入图表
            {result.excludedMonthlyCost > 0
              ? `（它们每月还占 ${formatCurrency(result.excludedMonthlyCost, currencySymbol)} 持有成本）`
              : ''}
            。上述百分比始终合计 100%。
          </Text>
        </View>
      )}
      {/* 点开某个分类，看这一类的具体资产 */}
      <AppBottomSheet
        visible={opened !== null}
        onClose={() => setOpened(null)}
        snapPoints={['55%', '90%']}
      >
        {opened !== null && (
          <View>
            <View
              style={[
                styles.sheetHeader,
                { borderBottomColor: theme.colors.outline },
              ]}
            >
              <Icon
                name={ASSET_CATEGORY_ICONS[opened] ?? 'Package'}
                size={22}
                color="primary"
              />
              <Text style={[styles.sheetTitle, { color: theme.colors.onSurface }]}>
                {AssetCategoryLabels[opened] ?? '其他'}
              </Text>
              <Text style={[styles.sheetCount, { color: theme.colors.onSurfaceVariant }]}>
                {(details[opened] ?? []).length} 项
              </Text>
            </View>

            {(details[opened] ?? []).map((item, index) => (
              <View
                key={item.assetId}
                style={[
                  styles.row,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: theme.colors.outline,
                  },
                ]}
              >
                <View style={styles.rowMain}>
                  <Text style={[styles.rowLabel, { color: theme.colors.onSurface }]}>{item.name}</Text>
                  <Text style={[styles.rowHint, { color: theme.colors.tertiary }]}>
                    {formatCurrency(item.monthlyCost, currencySymbol)}/月
                  </Text>
                </View>
                <Text style={[styles.rowAmount, { color: theme.colors.onSurface }]}>
                  {formatCurrency(item.value, currencySymbol)}
                </Text>
                <Text style={[styles.sheetShare, { color: theme.colors.primary }]}>
                  {isValue
                    ? ((item.value / Math.max(result.totalValue, 1)) * 100).toFixed(1)
                    : ((item.monthlyCost / Math.max(result.totalMonthlyCost, 1)) * 100).toFixed(1)}
                  %
                </Text>
              </View>
            ))}

            <View style={[styles.sheetTotal, { borderTopColor: theme.colors.outline }]}>
              <Text style={[styles.kvLabel, { color: theme.colors.onSurfaceVariant }]}>合计</Text>
              <Text style={[styles.kvValue, { color: theme.colors.onSurface }]}>
                {formatCurrency(
                  (details[opened] ?? []).reduce((sum, item) => sum + item.value, 0),
                  currencySymbol
                )}
              </Text>
            </View>
            <Text style={[styles.sheetHint, { color: theme.colors.tertiary }]}>
              占比按当前选中的{isValue ? '价值' : '成本'}口径计算。
            </Text>
          </View>
        )}
      </AppBottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  loadingText: { marginTop: 12, fontSize: 13 },
  heroCard: {
    margin: spacing.md,
    marginBottom: spacing.sm,
    borderRadius: radius.lg,
    padding: spacing.lg,
  },
  heroLabel: { fontSize: 13, opacity: 0.85 },
  heroAmount: { fontSize: 34, fontWeight: '700', marginTop: 4 },
  heroSub: { fontSize: 12, opacity: 0.85, marginTop: 6 },
  switchRow: {
    flexDirection: 'row',
    gap: 8,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
  },
  switchBtn: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: radius.md },
  section: { marginHorizontal: spacing.md, marginBottom: spacing.sm },
  sectionTitle: { fontSize: 16, fontWeight: '700', marginBottom: spacing.xs },
  emptyText: { fontSize: 13, lineHeight: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 12 },
  rowMain: { flex: 1 },
  rowTitleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rowLabel: { fontSize: 14, fontWeight: '500' },
  badge: { fontSize: 11, fontWeight: '600' },
  rowHint: { fontSize: 11, marginTop: 2 },
  rowRight: { alignItems: 'flex-end' },
  rowShare: { fontSize: 15, fontWeight: '700' },
  rowAmount: { fontSize: 11, marginTop: 2 },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginHorizontal: spacing.md,
    marginBottom: spacing.lg,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
  },
  noteText: { flex: 1, fontSize: 12, lineHeight: 18 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingBottom: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    marginBottom: spacing.xs,
  },
  sheetTitle: { flex: 1, fontSize: 17, fontWeight: '700' },
  sheetCount: { fontSize: 12 },
  sheetShare: { fontSize: 13, fontWeight: '600', width: 58, textAlign: 'right' },
  sheetTotal: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.sm,
    marginTop: spacing.xs,
  },
  kvLabel: { fontSize: 13 },
  kvValue: { fontSize: 15, fontWeight: '700' },
  sheetHint: { fontSize: 11, marginTop: spacing.sm, lineHeight: 16 },
});
