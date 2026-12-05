/**
 * 月报 / 年报页（REQ-2.2）
 * 选一个期间看汇总：期初期末、涨跌、持有成本、分类占比、最大变动。
 * 期间内没有快照的月份如实标「无数据」，不插值。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View, ActivityIndicator } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useAppTheme, formatCurrency } from '@/utils/format';
import { useSettingsStore } from '@/stores/settings-store';
import { AccountRepository } from '@/db/account-repository';
import { AssetRepository } from '@/db/asset-repository';
import { BalanceSnapshotRepository } from '@/db/balance-snapshot-repository';
import { ValuationRepository } from '@/db/valuation-repository';
import { NetWorthCalculator } from '@/engine/NetWorthCalculator';
import { AllocationCalculator } from '@/engine/AllocationCalculator';
import { HoldingCostCalculator } from '@/engine/HoldingCostCalculator';
import {
  buildMovers,
  buildPeriodReport,
  buildValuationsAsOf,
  getPeriodRange,
  shiftPeriod,
} from '@/engine/ReportBuilder';
import type { PeriodReport, ReportPeriod } from '@/engine/ReportBuilder';
import { exportReport } from '@/services/report-export-service';
import type { ReportFormat } from '@/services/report-export-service';
import { AssetCategoryLabels, AssetStatus } from '@/types/enums';
import type { Asset, HoldingCostResult, ValuationHistory } from '@/types/models';
import { useToast } from '@/hooks/useToast';
import { ASSET_CATEGORY_ICONS } from '@/theme/icons';
import { AppCard } from '@/components/ui/Card';
import { AppButton } from '@/components/ui/Button';
import { AppChip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { Icon } from '@/components/ui/Icon';
import { spacing, radius } from '@/theme/tokens';

type ReportKind = 'month' | 'year';

/** 与期间无关的原始数据，进页面读一次就够，翻页只拿它重算 */
interface ReportSources {
  assets: Asset[];
  histories: Map<string, ValuationHistory[]>;
  trendPoints: { date: string; netWorth: number }[];
  costs: Map<string, HoldingCostResult>;
}

function currentPeriod(kind: ReportKind): ReportPeriod {
  const now = new Date();
  return kind === 'month'
    ? { kind, year: now.getFullYear(), month: now.getMonth() + 1 }
    : { kind, year: now.getFullYear() };
}

export default function ReportsScreen() {
  const theme = useAppTheme();
  const { currencySymbol } = useSettingsStore();
  const toast = useToast();
  const [period, setPeriod] = useState<ReportPeriod>(currentPeriod('month'));
  const [report, setReport] = useState<PeriodReport | null>(null);
  const [exporting, setExporting] = useState<ReportFormat | null>(null);
  const sourcesRef = useRef<ReportSources | null>(null);
  // 聚焦时要知道当前是哪一期，但不能因为它变化就重新查库
  const periodRef = useRef(period);
  useEffect(() => {
    periodRef.current = period;
  }, [period]);

  const rebuild = useCallback((p: ReportPeriod, sources: ReportSources) => {
    const range = getPeriodRange(p);
    const allocation = AllocationCalculator.computeAllocation(
      AllocationCalculator.buildAllocationRows(
        sources.assets,
        buildValuationsAsOf(sources.assets, sources.histories, range.endDate),
        sources.costs
      )
    );

    setReport(
      buildPeriodReport({
        period: p,
        trendPoints: sources.trendPoints,
        allocation: allocation.byCategory,
        // 和占比页用同一个总额，别让两个页面报出两个数
        monthlyHoldingCost: allocation.grandMonthlyCost,
        movers: buildMovers(sources.assets, sources.histories, range.startDate, range.endDate),
      })
    );
  }, []);

  const loadSources = useCallback(async () => {
    const accounts = await AccountRepository.getAll();
    const assets = await AssetRepository.getByStatus(AssetStatus.ACTIVE);
    const tracked = assets.filter((asset) => asset.valuationTracking);

    const histories = new Map<string, ValuationHistory[]>();
    for (const asset of tracked) {
      histories.set(asset.id, await ValuationRepository.getByAsset(asset.id));
    }

    // 趋势点：沿用总览页那套按日期结转的口径，避免报告和首页对不上
    const datesDesc = await BalanceSnapshotRepository.getAllSnapshotDates();
    const snapshots = await BalanceSnapshotRepository.getAllSnapshotsChronological();
    const series = NetWorthCalculator.buildTrendSeries({
      accounts,
      trackedAssets: tracked,
      valuationHistories: histories,
      dates: [...datesDesc].reverse(),
      snapshots,
    });

    const costs = await HoldingCostCalculator.calculateAll(assets);
    const sources: ReportSources = {
      assets,
      histories,
      trendPoints: [...series.values()].map((point) => ({ date: point.date, netWorth: point.netWorth })),
      costs,
    };
    sourcesRef.current = sources;
    rebuild(periodRef.current, sources);
  }, [rebuild]);

  useFocusEffect(
    useCallback(() => {
      loadSources();
    }, [loadSources])
  );

  // 翻页时只重算，不再回数据库
  useEffect(() => {
    if (sourcesRef.current) rebuild(period, sourcesRef.current);
  }, [period, rebuild]);

  const switchKind = (kind: ReportKind) => setPeriod(currentPeriod(kind));

  const handleExport = async (format: ReportFormat) => {
    if (!report) return;
    setExporting(format);
    try {
      await exportReport(report, format, currencySymbol);
      toast.show(
        format === 'csv' ? 'CSV 已导出，可用 Excel 打开' : 'HTML 报告已导出，浏览器里打印就能存成 PDF',
        'success'
      );
    } catch (err) {
      toast.show(`导出失败：${(err as Error).message}`, 'error');
    } finally {
      setExporting(null);
    }
  };

  return (
    <ScrollView style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <View style={styles.kindRow}>
        {(['month', 'year'] as ReportKind[]).map((kind) => (
          <AppChip
            key={kind}
            label={kind === 'month' ? '月报' : '年报'}
            selected={period.kind === kind}
            onPress={() => switchKind(kind)}
          />
        ))}
      </View>

      <View style={[styles.periodBar, { backgroundColor: theme.colors.surfaceVariant }]}>
        <TouchableOpacity testID="period-prev" onPress={() => setPeriod(shiftPeriod(period, -1))} hitSlop={10}>
          <Icon name="ChevronLeft" size={22} color="onSurfaceVariant" />
        </TouchableOpacity>
        <Text style={[styles.periodLabel, { color: theme.colors.onSurface }]}>
          {report?.periodLabel ?? ''}
        </Text>
        <TouchableOpacity testID="period-next" onPress={() => setPeriod(shiftPeriod(period, 1))} hitSlop={10}>
          <Icon name="ChevronRight" size={22} color="onSurfaceVariant" />
        </TouchableOpacity>
      </View>

      {!report ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator size="large" color={theme.colors.primary} />
          <Text style={[styles.loadingText, { color: theme.colors.onSurfaceVariant }]}>正在生成报告…</Text>
        </View>
      ) : !report.hasData ? (
        <EmptyState
          icon="ChartBar"
          title={`${report.periodLabel}没有快照`}
          description="这个期间一次净资产记录都没有，报告不给你编数字。去账户页更新余额后再看"
          actionLabel="去账户页"
          onAction={() => router.push('/accounts')}
        />
      ) : (
        <>
          <AppCard style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.colors.onSurface }]}>净资产</Text>
            <Text style={[styles.bigNumber, { color: theme.colors.onSurface }]}>
              {formatCurrency(report.closingNetWorth ?? 0, currencySymbol)}
            </Text>
            {report.change !== null && (
              <Text
                style={[
                  styles.changeText,
                  { color: report.change >= 0 ? theme.colors.success : theme.colors.error },
                ]}
              >
                {report.change >= 0 ? '↑' : '↓'} {formatCurrency(Math.abs(report.change), currencySymbol)}
                {report.changeRate !== null ? `（${report.changeRate >= 0 ? '+' : ''}${report.changeRate.toFixed(1)}%）` : ''}
              </Text>
            )}
            <View style={[styles.divider, { backgroundColor: theme.colors.outline }]} />
            <View style={styles.kvRow}>
              <Text style={[styles.kvLabel, { color: theme.colors.onSurfaceVariant }]}>期初</Text>
              <Text style={[styles.kvValue, { color: theme.colors.onSurface }]}>
                {report.openingNetWorth === null ? '无记录' : formatCurrency(report.openingNetWorth, currencySymbol)}
              </Text>
            </View>
            <View style={styles.kvRow}>
              <Text style={[styles.kvLabel, { color: theme.colors.onSurfaceVariant }]}>
                持有成本（{report.monthCount} 个月）
              </Text>
              <Text style={[styles.kvValue, { color: theme.colors.onSurface }]}>
                {formatCurrency(report.holdingCostTotal, currencySymbol)}
              </Text>
            </View>
          </AppCard>

          {report.monthsWithoutData.length > 0 && (
            <View style={[styles.noteBox, { backgroundColor: theme.colors.surfaceVariant }]}>
              <Icon name="Info" size={14} color="onSurfaceVariant" />
              <Text style={[styles.noteText, { color: theme.colors.onSurfaceVariant }]}>
                这几个月份没有净值快照：
                {report.monthsWithoutData.map((m) => `${Number(m.slice(5))} 月`).join('、')}
                。报告不插值，缺的就是缺的。
              </Text>
            </View>
          )}

          {period.kind === 'year' && (
            <AppCard style={styles.section}>
              <Text style={[styles.sectionTitle, { color: theme.colors.onSurface }]}>逐月</Text>
              {report.trend.map((point, index) => (
                <View
                  key={point.month}
                  style={[
                    styles.row,
                    index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.outline },
                  ]}
                >
                  <Text style={[styles.rowLabel, { color: theme.colors.onSurface }]}>
                    {Number(point.month.slice(5))} 月
                  </Text>
                  <Text
                    style={[
                      styles.rowAmount,
                      { color: point.hasData ? theme.colors.onSurface : theme.colors.tertiary },
                    ]}
                  >
                    {point.hasData ? formatCurrency(point.netWorth ?? 0, currencySymbol) : '无数据'}
                  </Text>
                </View>
              ))}
            </AppCard>
          )}

          {report.allocation.length > 0 && (
            <AppCard style={styles.section}>
              <Text style={[styles.sectionTitle, { color: theme.colors.onSurface }]}>期末资产占比</Text>
              {report.allocation.map((row, index) => (
                <View
                  key={row.category}
                  style={[
                    styles.row,
                    index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.outline },
                  ]}
                >
                  <Icon name={ASSET_CATEGORY_ICONS[row.category] ?? 'Package'} size={18} color="onSurfaceVariant" />
                  <Text style={[styles.rowLabelFlex, { color: theme.colors.onSurface }]}>
                    {AssetCategoryLabels[row.category] ?? '其他'}
                  </Text>
                  <Text style={[styles.rowShare, { color: theme.colors.primary }]}>
                    {row.valueShare.toFixed(1)}%
                  </Text>
                  <Text style={[styles.rowAmount, { color: theme.colors.onSurfaceVariant }]}>
                    {formatCurrency(row.value, currencySymbol)}
                  </Text>
                </View>
              ))}
            </AppCard>
          )}

          {report.movers.length > 0 && (
            <AppCard style={styles.section}>
              <Text style={[styles.sectionTitle, { color: theme.colors.onSurface }]}>最大变动</Text>
              {report.movers.map((mover, index) => (
                <View
                  key={mover.assetId}
                  style={[
                    styles.row,
                    index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.outline },
                  ]}
                >
                  <Text style={[styles.rowLabelFlex, { color: theme.colors.onSurface }]}>{mover.name}</Text>
                  <Text style={[styles.rowAmount, { color: theme.colors.onSurfaceVariant }]}>
                    {formatCurrency(mover.from, currencySymbol)} → {formatCurrency(mover.to, currencySymbol)}
                  </Text>
                  <Text
                    style={{
                      fontSize: 13,
                      fontWeight: '600',
                      color: mover.delta >= 0 ? theme.colors.success : theme.colors.error,
                    }}
                  >
                    {mover.delta >= 0 ? '+' : '-'}
                    {formatCurrency(Math.abs(mover.delta), currencySymbol)}
                  </Text>
                </View>
              ))}
            </AppCard>
          )}

          <View style={styles.exportRow}>
            <AppButton
              title="导出 CSV"
              variant="secondary"
              icon="FileSpreadsheet"
              onPress={() => handleExport('csv')}
              loading={exporting === 'csv'}
              disabled={exporting !== null}
              style={styles.exportBtn}
            />
            <AppButton
              title="导出 HTML 报告"
              variant="secondary"
              icon="FileText"
              onPress={() => handleExport('html')}
              loading={exporting === 'html'}
              disabled={exporting !== null}
              style={styles.exportBtn}
            />
          </View>
          <Text style={[styles.footnote, { color: theme.colors.tertiary }]}>
            HTML 报告可在浏览器里打印成 PDF；CSV 用 Excel 打开。
          </Text>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  kindRow: { flexDirection: 'row', paddingHorizontal: spacing.md, paddingTop: spacing.md },
  periodBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    margin: spacing.md,
    marginBottom: spacing.sm,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
  },
  periodLabel: { fontSize: 16, fontWeight: '600' },
  loadingBox: { height: 200, alignItems: 'center', justifyContent: 'center' },
  loadingText: { marginTop: 12, fontSize: 13 },
  section: { marginHorizontal: spacing.md, marginBottom: spacing.sm },
  sectionTitle: { fontSize: 16, fontWeight: '700', marginBottom: spacing.xs },
  bigNumber: { fontSize: 30, fontWeight: '700' },
  changeText: { fontSize: 14, fontWeight: '600', marginTop: 6 },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: spacing.sm },
  kvRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6 },
  kvLabel: { fontSize: 13 },
  kvValue: { fontSize: 14, fontWeight: '600' },
  noteBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginHorizontal: spacing.md,
    marginBottom: spacing.sm,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
  },
  noteText: { flex: 1, fontSize: 12, lineHeight: 18 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: 10 },
  rowLabel: { flex: 1, fontSize: 14 },
  rowLabelFlex: { flex: 1, fontSize: 14, fontWeight: '500' },
  rowShare: { fontSize: 14, fontWeight: '700' },
  rowAmount: { fontSize: 13 },
  exportRow: {
    flexDirection: 'row',
    gap: 8,
    marginHorizontal: spacing.md,
    marginTop: spacing.xs,
  },
  exportBtn: { flex: 1 },
  footnote: {
    fontSize: 11,
    marginHorizontal: spacing.md,
    marginTop: spacing.sm,
    marginBottom: spacing.lg,
    lineHeight: 16,
  },
});
