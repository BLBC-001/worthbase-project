/**
 * 月报 / 年报汇总（REQ-2.2）
 * 输入期间的净资产趋势点，产出报告需要的期初、期末、变化、成本、占比、最大变动。
 * 某个月没有快照就标 no-data，绝不插值。
 */

import type { AssetCategory } from '@/types/enums';

export interface ReportPeriod {
  kind: 'month' | 'year';
  year: number;
  /** kind = 'month' 时必填，1-12 */
  month?: number;
}

export interface TrendInput {
  date: string; // YYYY-MM-DD
  netWorth: number;
}

export interface ReportCategoryRow {
  category: AssetCategory;
  value: number;
  valueShare: number;
  monthlyCost: number;
  costShare: number;
}

export interface ReportMover {
  assetId: string;
  name: string;
  from: number;
  to: number;
  delta: number;
}

export interface ReportTrendPoint {
  month: string; // YYYY-MM
  netWorth: number | null;
  hasData: boolean;
}

export interface PeriodReport {
  periodLabel: string;
  startDate: string;
  endDate: string;
  monthCount: number;
  openingNetWorth: number | null;
  closingNetWorth: number | null;
  change: number | null;
  changeRate: number | null;
  holdingCostTotal: number;
  allocation: ReportCategoryRow[];
  movers: ReportMover[];
  trend: ReportTrendPoint[];
  monthsWithoutData: string[];
  hasData: boolean;
}

export interface ReportInput {
  period: ReportPeriod;
  /** 期间及之前的所有趋势点，按日期升序 */
  trendPoints: TrendInput[];
  /** 期末的分类占比（AllocationCalculator.computeAllocation 的结果） */
  allocation: ReportCategoryRow[];
  /** 当前月持有成本，按期间月数折算合计 */
  monthlyHoldingCost: number;
  /** 期间内估值有变化的资产，由服务层从估值历史算出 */
  movers?: ReportMover[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** 期间 → 起止日期与逐月列表 */
export function getPeriodRange(period: ReportPeriod): {
  startDate: string;
  endDate: string;
  months: string[];
  label: string;
} {
  if (period.kind === 'month') {
    const month = period.month ?? 1;
    const mm = pad2(month);
    const startDate = `${period.year}-${mm}-01`;
    const endDate = `${period.year}-${mm}-${pad2(lastDayOfMonth(period.year, month))}`;
    return { startDate, endDate, months: [`${period.year}-${mm}`], label: `${period.year}年${month}月` };
  }

  const months: string[] = [];
  for (let m = 1; m <= 12; m++) months.push(`${period.year}-${pad2(m)}`);
  return { startDate: `${period.year}-01-01`, endDate: `${period.year}-12-31`, months, label: `${period.year}年` };
}

function monthOf(date: string): string {
  return date.substring(0, 7);
}

export function buildPeriodReport(input: ReportInput): PeriodReport {
  const { startDate, endDate, months, label } = getPeriodRange(input.period);
  const points = [...input.trendPoints].sort((a, b) => a.date.localeCompare(b.date));

  // 期初取期间开始前最近一个点，期末取期间内最后一个点。
  // 期间内一个快照都没有就当作没数据，不拿期间外的旧值充当期末。
  const before = points.filter((p) => p.date < startDate);
  const opening = before.length > 0 ? before[before.length - 1].netWorth : null;
  const inPeriod = points.filter((p) => p.date >= startDate && p.date <= endDate);
  const closing = inPeriod.length > 0 ? inPeriod[inPeriod.length - 1].netWorth : null;

  const change = opening !== null && closing !== null ? closing - opening : null;
  // opening 为 0 时无法算变化率，给 null 而不是 Infinity
  const changeRate =
    change !== null && opening !== null && opening !== 0 ? (change / Math.abs(opening)) * 100 : null;

  const trend: ReportTrendPoint[] = months.map((month) => {
    const inMonth = points.filter((p) => monthOf(p.date) === month);
    const last = inMonth.length > 0 ? inMonth[inMonth.length - 1].netWorth : null;
    return { month, netWorth: last, hasData: last !== null };
  });

  const monthsWithoutData = trend.filter((t) => !t.hasData).map((t) => t.month);

  const movers = [...(input.movers ?? [])]
    .filter((m) => m.delta !== 0)
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
    .slice(0, 3);

  return {
    periodLabel: label,
    startDate,
    endDate,
    monthCount: months.length,
    openingNetWorth: opening,
    closingNetWorth: closing,
    change,
    changeRate,
    holdingCostTotal: input.monthlyHoldingCost * months.length,
    allocation: input.allocation,
    movers,
    trend,
    monthsWithoutData,
    hasData: closing !== null,
  };
}

/** 从估值历史算出期间内的估值变动，供「最大变动项」使用 */
export function buildMovers(
  assets: { id: string; name: string }[],
  valuationsByAsset: Map<string, { recordedDate: string; valuation: number }[]>,
  startDate: string,
  endDate: string
): ReportMover[] {
  const movers: ReportMover[] = [];

  for (const asset of assets) {
    const history = valuationsByAsset.get(asset.id) ?? [];
    const inPeriod = history.filter((v) => v.recordedDate >= startDate && v.recordedDate <= endDate);
    const before = history.filter((v) => v.recordedDate < startDate);

    const from = before.length > 0 ? before[before.length - 1].valuation : null;
    const to = inPeriod.length > 0 ? inPeriod[inPeriod.length - 1].valuation : null;
    if (from === null || to === null) continue;

    movers.push({ assetId: asset.id, name: asset.name, from, to, delta: to - from });
  }

  return movers;
}

/** 前后翻一期：月报按月进位（跨年自动进位），年报按年加减 */
export function shiftPeriod(period: ReportPeriod, delta: number): ReportPeriod {
  if (period.kind === 'year') {
    return { kind: 'year', year: period.year + delta };
  }
  const index = period.year * 12 + ((period.month ?? 1) - 1) + delta;
  const year = Math.floor(index / 12);
  const month = (((index % 12) + 12) % 12) + 1;
  return { kind: 'month', year, month };
}

/** 某个日期时点各资产的估值，没记录的回落到购入价，和趋势序列一个口径 */
export function buildValuationsAsOf(
  assets: { id: string; purchasePrice: number; valuationTracking: boolean }[],
  histories: Map<string, { recordedDate: string; valuation: number }[]>,
  date: string
): Map<string, number> {
  const values = new Map<string, number>();
  for (const asset of assets) {
    if (!asset.valuationTracking) continue;
    const history = histories.get(asset.id) ?? [];
    let latest: number | null = null;
    for (let i = history.length - 1; i >= 0; i--) {
      if (history[i].recordedDate <= date) {
        latest = history[i].valuation;
        break;
      }
    }
    values.set(asset.id, latest ?? asset.purchasePrice);
  }
  return values;
}

export const ReportBuilder = { buildPeriodReport, buildMovers, getPeriodRange, shiftPeriod, buildValuationsAsOf };
