/**
 * WorthBase (家底) - Allocation Calculator
 *
 * 资产占比分析（Task2 REQ-2.1）：按 8 个资产分类聚合「当前估值」与「月持有成本」，
 * 再换算成占比。
 *
 * 三条必须守住的口径：
 *
 * 1. **与总览页同数**：价值口径逐条对齐 `NetWorthCalculator.calculate()` ——
 *    只有 ACTIVE 且开启估值追踪的资产计入，估值取「最新快照 ?? currentValuation」。
 *    否则占比图合计与首页的「资产估值」对不上，用户第一眼就会发现。
 * 2. **百分比必须合计 100.0%**：逐类四舍五入到 1 位小数后，把舍入误差补给占比最大的一类。
 *    不做这步的话，三个分类各 33.3% 会显示成 99.9%。
 * 3. **不静默丢数据**：无估值的资产不进图表，但计数与它们贡献的月成本单独返回，
 *    由 UI 在脚注里说明；分类缺失一律归「其他」。
 *
 * 纯函数：不碰数据库。估值与持有成本由调用方预取（见 `buildAllocationRows`）。
 */

import type { Asset, HoldingCostResult } from '@/types/models';
import { AssetCategory, AssetStatus } from '@/types/enums';

/** 一个参与占比计算的资产行（估值可能缺失，缺失即「未估值」） */
export interface AllocationAssetRow {
  assetId: string;
  /** 数据库里可能是 null，也可能是历史遗留的未知枚举值 */
  category: AssetCategory | string | null;
  /** 当前估值；null = 该资产没有可用于展示的价值 */
  value: number | null;
  /** 月持有成本（分摊 + 经常性支出 + 维护） */
  monthlyCost: number;
}

/** 单个分类的聚合结果 */
export interface CategoryAllocation {
  category: AssetCategory;
  /** 分类内资产价值合计 */
  value: number;
  /** 价值占比，0–100，1 位小数；无有效总值时为 0 */
  valueShare: number;
  /** 分类内月持有成本合计 */
  monthlyCost: number;
  /** 成本占比，0–100，1 位小数；无有效总成本时为 0 */
  costShare: number;
  /** 该分类下计入图表的资产数量 */
  itemCount: number;
}

export interface AllocationResult {
  /** 按价值降序的分类列表 */
  byCategory: CategoryAllocation[];
  totalValue: number;
  totalMonthlyCost: number;
  /** 是否有可展示的价值占比（总值为 0 时为 false） */
  sharesAvailable: boolean;
  /** 是否有可展示的成本占比（总成本为 0 时为 false） */
  costSharesAvailable: boolean;
  /** 每月最烧钱的分类；无成本数据时为 null */
  topCostCategory: AssetCategory | null;
  /** 因「未估值」被排除出图表的资产数量（脚注用） */
  excludedCount: number;
  /** 被排除资产仍占用的月持有成本，避免静默丢弃 */
  excludedMonthlyCost: number;
}

const KNOWN_CATEGORIES = new Set<string>(Object.values(AssetCategory));

/** 未知或缺失的分类统一归入「其他」，任何价值都不会被丢掉 */
function normalizeCategory(raw: AssetCategory | string | null | undefined): AssetCategory {
  return raw != null && KNOWN_CATEGORIES.has(raw as string)
    ? (raw as AssetCategory)
    : AssetCategory.OTHER;
}

/** 四舍五入到 1 位小数；加 EPSILON 规避 0.15 → 1.4 这类二进制误差 */
function round1(value: number): number {
  return Math.round((value + Number.EPSILON) * 10) / 10;
}

/** 取非负有限数，脏数据一律按 0 处理 */
function sanitize(value: number | null | undefined): number {
  return value != null && Number.isFinite(value) && value > 0 ? value : 0;
}

function sumBy<T>(list: T[], pick: (item: T) => number): number {
  return list.reduce((total, item) => total + pick(item), 0);
}

/**
 * 核心聚合：把资产行折算成分类占比。
 *
 * 规则：
 * - `value == null`（未估值）的行不进图表，只计入 `excludedCount` / `excludedMonthlyCost`
 * - 只输出「有值或有成本」的分类；全零分类不进图
 * - 价值降序 → 成本降序 → 分类名，保证排序稳定（同样的数据永远同样的顺序）
 */
export function computeAllocation(rows: AllocationAssetRow[]): AllocationResult {
  const buckets = new Map<
    AssetCategory,
    { value: number; monthlyCost: number; itemCount: number }
  >();
  let excludedCount = 0;
  let excludedMonthlyCost = 0;

  for (const row of rows) {
    const category = normalizeCategory(row.category);
    const cost = sanitize(row.monthlyCost);
    // 0 是合法的「估值为 0」（东西还在，只是不值钱），只有 null / 负数 / NaN 算未估值
    const value = row.value != null && Number.isFinite(row.value) && row.value >= 0
      ? row.value
      : null;

    if (value == null) {
      excludedCount += 1;
      excludedMonthlyCost += cost;
      continue;
    }

    const bucket = buckets.get(category) ?? { value: 0, monthlyCost: 0, itemCount: 0 };
    bucket.value += value;
    bucket.monthlyCost += cost;
    bucket.itemCount += 1;
    buckets.set(category, bucket);
  }

  const totalValue = sumBy([...buckets.values()], (bucket) => bucket.value);
  const totalMonthlyCost = sumBy([...buckets.values()], (bucket) => bucket.monthlyCost);
  const sharesAvailable = totalValue > 0;
  const costSharesAvailable = totalMonthlyCost > 0;

  const byCategory: CategoryAllocation[] = [...buckets.entries()]
    .filter(([, bucket]) => bucket.value > 0 || bucket.monthlyCost > 0)
    .map(([category, bucket]) => ({
      category,
      value: bucket.value,
      monthlyCost: bucket.monthlyCost,
      itemCount: bucket.itemCount,
      valueShare: sharesAvailable ? round1((bucket.value / totalValue) * 100) : 0,
      costShare: costSharesAvailable ? round1((bucket.monthlyCost / totalMonthlyCost) * 100) : 0,
    }))
    .sort(
      (a, b) =>
        b.value - a.value ||
        b.monthlyCost - a.monthlyCost ||
        a.category.localeCompare(b.category)
    );

  // 舍入误差补给占比最大的一类，保证展示值恰好合计 100.0
  if (sharesAvailable && byCategory.length > 0) {
    const rounded = sumBy(byCategory, (row) => row.valueShare);
    const diff = round1(100 - rounded);
    if (diff !== 0) {
      byCategory[0].valueShare = Math.max(0, round1(byCategory[0].valueShare + diff));
    }
  }
  if (costSharesAvailable && byCategory.length > 0) {
    const rounded = sumBy(byCategory, (row) => row.costShare);
    const diff = round1(100 - rounded);
    if (diff !== 0) {
      let heaviest = 0;
      for (let i = 1; i < byCategory.length; i++) {
        if (byCategory[i].monthlyCost > byCategory[heaviest].monthlyCost) heaviest = i;
      }
      byCategory[heaviest].costShare = Math.max(
        0,
        round1(byCategory[heaviest].costShare + diff)
      );
    }
  }

  let topCostCategory: AssetCategory | null = null;
  if (costSharesAvailable) {
    topCostCategory = byCategory.reduce((heaviest, row) =>
      row.monthlyCost > heaviest.monthlyCost ? row : heaviest
    ).category;
  }

  return {
    byCategory,
    totalValue,
    totalMonthlyCost,
    sharesAvailable,
    costSharesAvailable,
    topCostCategory,
    excludedCount,
    excludedMonthlyCost,
  };
}

/**
 * 从资产列表与预取数据构建参与计算的行。
 *
 * - 只保留 ACTIVE 资产：退役/已售的资产不属于「当前家底构成」
 * - 未开启估值追踪 → `value = null`（未估值）
 * - 估值取值顺序与 `NetWorthCalculator.calculate()` 一致：最新快照 → currentValuation
 */
export function buildAllocationRows(
  assets: Asset[],
  latestValuations: Map<string, number>,
  monthlyCosts: Map<string, number | HoldingCostResult>
): AllocationAssetRow[] {
  return assets
    .filter((asset) => asset.status === AssetStatus.ACTIVE)
    .map((asset) => {
      const rawCost = monthlyCosts.get(asset.id);
      const monthlyCost =
        typeof rawCost === 'number' ? rawCost : rawCost?.monthlyTotal ?? 0;

      return {
        assetId: asset.id,
        category: asset.category,
        value: resolveCurrentValue(asset, latestValuations),
        monthlyCost,
      };
    });
}

/** 当前估值：未追踪估值的资产直接视为「未估值」 */
function resolveCurrentValue(asset: Asset, latestValuations: Map<string, number>): number | null {
  if (!asset.valuationTracking) return null;
  const fromHistory = latestValuations.get(asset.id);
  const value = fromHistory ?? asset.currentValuation ?? null;
  return value == null ? null : value;
}

export const AllocationCalculator = {
  computeAllocation,
  buildAllocationRows,
};
