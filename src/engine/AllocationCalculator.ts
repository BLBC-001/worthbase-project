/**
 * 资产占比计算（REQ-2.1）
 * 按分类聚合当前估值和月持有成本，算占比。
 * 价值口径和 NetWorthCalculator 保持一致，否则和首页对不上。
 */

import type { Asset, HoldingCostResult } from '@/types/models';
import { AssetCategory, AssetStatus } from '@/types/enums';

export interface AllocationAssetRow {
  assetId: string;
  category: AssetCategory | string | null;
  value: number | null;
  monthlyCost: number;
}

export interface CategoryAllocation {
  category: AssetCategory;
  value: number;
  valueShare: number;
  monthlyCost: number;
  costShare: number;
  itemCount: number;
}

export interface AllocationResult {
  byCategory: CategoryAllocation[];
  totalValue: number;
  totalMonthlyCost: number;
  /** 全部使用中资产的月成本，含没估值、进不了图的那批。对外展示总额用它 */
  grandMonthlyCost: number;
  sharesAvailable: boolean;
  costSharesAvailable: boolean;
  topCostCategory: AssetCategory | null;
  excludedCount: number;
  excludedMonthlyCost: number;
}

const CATEGORIES = new Set<string>(Object.values(AssetCategory));

/** 不在 8 个分类里的老数据一律归到「其他」，别让它们从图里消失 */
export function normalizeCategory(raw: AllocationAssetRow['category']): AssetCategory {
  return raw && CATEGORIES.has(raw) ? (raw as AssetCategory) : AssetCategory.OTHER;
}

function round1(n: number): number {
  return Math.round((n + Number.EPSILON) * 10) / 10;
}

function toCost(n: number | null | undefined): number {
  return n != null && Number.isFinite(n) && n > 0 ? n : 0;
}

export function computeAllocation(rows: AllocationAssetRow[]): AllocationResult {
  const buckets = new Map<AssetCategory, { value: number; monthlyCost: number; itemCount: number }>();
  let excludedCount = 0;
  let excludedMonthlyCost = 0;

  for (const row of rows) {
    const category = normalizeCategory(row.category);
    const cost = toCost(row.monthlyCost);
    // 估值为 0 是合法的（东西在，只是不值钱），只有 null / 负数 / NaN 才算没估值
    const value = row.value != null && Number.isFinite(row.value) && row.value >= 0 ? row.value : null;

    if (value === null) {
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

  const totalValue = [...buckets.values()].reduce((sum, b) => sum + b.value, 0);
  const totalMonthlyCost = [...buckets.values()].reduce((sum, b) => sum + b.monthlyCost, 0);
  const sharesAvailable = totalValue > 0;
  const costSharesAvailable = totalMonthlyCost > 0;

  const byCategory: CategoryAllocation[] = [...buckets.entries()]
    .filter(([, b]) => b.value > 0 || b.monthlyCost > 0)
    .map(([category, b]) => ({
      category,
      value: b.value,
      monthlyCost: b.monthlyCost,
      itemCount: b.itemCount,
      valueShare: sharesAvailable ? round1((b.value / totalValue) * 100) : 0,
      costShare: costSharesAvailable ? round1((b.monthlyCost / totalMonthlyCost) * 100) : 0,
    }))
    .sort((a, b) => b.value - a.value || b.monthlyCost - a.monthlyCost || a.category.localeCompare(b.category));

  // 四舍五入之后可能差 0.1%，把这点误差补给占比最大的那类，保证展示值加起来是 100
  if (sharesAvailable && byCategory.length > 0) {
    const diff = round1(100 - byCategory.reduce((sum, c) => sum + c.valueShare, 0));
    if (diff !== 0) byCategory[0].valueShare = Math.max(0, round1(byCategory[0].valueShare + diff));
  }
  if (costSharesAvailable && byCategory.length > 0) {
    const diff = round1(100 - byCategory.reduce((sum, c) => sum + c.costShare, 0));
    if (diff !== 0) {
      let heaviest = 0;
      for (let i = 1; i < byCategory.length; i++) {
        if (byCategory[i].monthlyCost > byCategory[heaviest].monthlyCost) heaviest = i;
      }
      byCategory[heaviest].costShare = Math.max(0, round1(byCategory[heaviest].costShare + diff));
    }
  }

  const topCostCategory = costSharesAvailable
    ? byCategory.reduce((a, b) => (b.monthlyCost > a.monthlyCost ? b : a)).category
    : null;

  return {
    byCategory,
    totalValue,
    totalMonthlyCost,
    grandMonthlyCost: totalMonthlyCost + excludedMonthlyCost,
    sharesAvailable,
    costSharesAvailable,
    topCostCategory,
    excludedCount,
    excludedMonthlyCost,
  };
}

/** 资产列表 → 计算行。退役和已售的资产不算当前构成 */
export function buildAllocationRows(
  assets: Asset[],
  latestValuations: Map<string, number>,
  monthlyCosts: Map<string, number | HoldingCostResult>
): AllocationAssetRow[] {
  return assets
    .filter((asset) => asset.status === AssetStatus.ACTIVE)
    .map((asset) => {
      const raw = monthlyCosts.get(asset.id);
      return {
        assetId: asset.id,
        category: asset.category,
        value: asset.valuationTracking ? latestValuations.get(asset.id) ?? asset.currentValuation ?? null : null,
        monthlyCost: typeof raw === 'number' ? raw : raw?.monthlyTotal ?? 0,
      };
    });
}

export const AllocationCalculator = { computeAllocation, buildAllocationRows, normalizeCategory };
