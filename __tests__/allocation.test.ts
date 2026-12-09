/// <reference types="jest" />

/**
 * 资产占比计算的测试
 */

import {
  AllocationCalculator,
  buildAllocationRows,
  computeAllocation,
} from '@/engine/AllocationCalculator';
import type { AllocationAssetRow } from '@/engine/AllocationCalculator';
import { AssetCategory, AmortizationType, AssetStatus } from '@/types/enums';
import type { Asset, HoldingCostResult } from '@/types/models';

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'asset-1',
    name: '测试资产',
    category: AssetCategory.ELECTRONICS,
    purchaseDate: '2025-01-01',
    purchasePrice: 10000,
    amortizationType: AmortizationType.EXPECTED_LIFESPAN,
    expectedLifespanMonths: 36,
    residualValue: null,
    valuationTracking: true,
    currentValuation: 8000,
    usageTracking: false,
    initialUseCount: 0,
    status: AssetStatus.ACTIVE,
    sellDate: null,
    sellPrice: null,
    weightGrams: null,
    imagePath: null,
    icon: null,
    annualDepreciationRate: null,
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    ...overrides,
  };
}

function r(
  assetId: string,
  category: AssetCategory | string | null,
  value: number | null,
  monthlyCost = 0
): AllocationAssetRow {
  return { assetId, category, value, monthlyCost };
}

function costResult(monthlyTotal: number): HoldingCostResult {
  return {
    monthlyAmortization: monthlyTotal,
    monthlyRecurring: 0,
    monthlyMaintenance: 0,
    monthlyTotal,
    dailyAverage: monthlyTotal / 30,
    accumulatedTotal: 0,
    remainingUnamortized: 0,
  };
}

describe('按分类聚合', () => {
  test('同一类的资产合并，按价值从大到小排', () => {
    const result = computeAllocation([
      r('a1', AssetCategory.VEHICLE, 100000, 1000),
      r('a2', AssetCategory.ELECTRONICS, 5000, 200),
      r('a3', AssetCategory.VEHICLE, 50000, 500),
    ]);

    expect(result.byCategory).toHaveLength(2);
    expect(result.byCategory[0].category).toBe(AssetCategory.VEHICLE);
    expect(result.byCategory[0].value).toBe(150000);
    expect(result.byCategory[0].itemCount).toBe(2);
    expect(result.byCategory[0].monthlyCost).toBe(1500);
    expect(result.byCategory[1].category).toBe(AssetCategory.ELECTRONICS);
    expect(result.byCategory[1].value).toBe(5000);
    expect(result.totalValue).toBe(155000);
    expect(result.totalMonthlyCost).toBe(1700);
  });

  test('三个分类各占三分之一，百分比加起来要正好 100', () => {
    const result = computeAllocation([
      r('a1', AssetCategory.VEHICLE, 1),
      r('a2', AssetCategory.HOME, 1),
      r('a3', AssetCategory.LUXURY, 1),
    ]);

    const sum = result.byCategory.reduce((total, c) => total + c.valueShare, 0);
    expect(sum).toBeCloseTo(100, 5);
    // 33.3 × 3 只有 99.9，差的那 0.1 补给排在最前的
    expect(result.byCategory[0].valueShare).toBe(33.4);
    expect(result.byCategory[1].valueShare).toBe(33.3);
    expect(result.byCategory[2].valueShare).toBe(33.3);
  });

  test('只有一个分类就是 100%', () => {
    const result = computeAllocation([r('a1', AssetCategory.HOME, 250000, 800)]);
    expect(result.byCategory).toHaveLength(1);
    expect(result.byCategory[0].valueShare).toBe(100);
    expect(result.byCategory[0].costShare).toBe(100);
    expect(result.sharesAvailable).toBe(true);
  });

  test('占比只保留一位小数', () => {
    const result = computeAllocation([
      r('a1', AssetCategory.VEHICLE, 30000),
      r('a2', AssetCategory.HOME, 70000),
    ]);
    expect(result.byCategory[0].valueShare).toBe(70);
    expect(result.byCategory[1].valueShare).toBe(30);
  });
});

describe('边界情况', () => {
  test('传空数组进去，返回空结果不报错', () => {
    const result = computeAllocation([]);
    expect(result.byCategory).toHaveLength(0);
    expect(result.totalValue).toBe(0);
    expect(result.totalMonthlyCost).toBe(0);
    expect(result.sharesAvailable).toBe(false);
    expect(result.costSharesAvailable).toBe(false);
    expect(result.topCostCategory).toBeNull();
    expect(result.excludedCount).toBe(0);
  });

  test('总值为 0 时不算价值占比，成本占比照常', () => {
    const result = computeAllocation([
      r('a1', AssetCategory.VEHICLE, null, 1200),
      r('a2', AssetCategory.HOME, 0, 300),
    ]);

    expect(result.totalValue).toBe(0);
    expect(result.sharesAvailable).toBe(false);
    expect(result.byCategory).toHaveLength(1); // 估值 0 但有成本，成本视图里还在
    expect(result.byCategory[0].valueShare).toBe(0);
    expect(result.costSharesAvailable).toBe(true);
    expect(result.byCategory[0].costShare).toBe(100);
    expect(result.excludedCount).toBe(1);
    expect(result.excludedMonthlyCost).toBe(1200);
  });

  test('没估值的资产踢出图表，但数量和成本要报出来', () => {
    const result = computeAllocation([
      r('a1', AssetCategory.VEHICLE, 200000, 2000),
      r('a2', AssetCategory.HOME, null, 1500),
      r('a3', AssetCategory.LUXURY, null, 300),
    ]);

    expect(result.byCategory).toHaveLength(1);
    expect(result.byCategory[0].value).toBe(200000);
    expect(result.excludedCount).toBe(2);
    expect(result.excludedMonthlyCost).toBe(1800);
    expect(result.totalMonthlyCost).toBe(2000);
  });

  test('对外展示的月成本要把没估值的也算进去', () => {
    const result = computeAllocation([
      r('a1', AssetCategory.VEHICLE, 200000, 2000),
      r('a2', AssetCategory.HOME, null, 1500),
    ]);

    // 图里只有 2000，但钱实际花出去 3500
    expect(result.totalMonthlyCost).toBe(2000);
    expect(result.grandMonthlyCost).toBe(3500);
  });

  test('没有未估值资产时，两个成本数字相等', () => {
    const result = computeAllocation([r('a1', AssetCategory.VEHICLE, 1000, 400)]);
    expect(result.grandMonthlyCost).toBe(result.totalMonthlyCost);
    expect(result.grandMonthlyCost).toBe(400);
  });

  test('分类缺失或者乱填，一律算「其他」', () => {
    const result = computeAllocation([
      r('a1', null, 1000),
      r('a2', 'unknown_category', 2000),
      r('a3', AssetCategory.HOME, 7000),
    ]);

    const other = result.byCategory.find((c) => c.category === AssetCategory.OTHER);
    expect(other).toBeDefined();
    expect(other?.value).toBe(3000);
    expect(other?.itemCount).toBe(2);
    expect(result.totalValue).toBe(10000);
  });

  test('负成本、NaN 这种脏数据不能污染占比', () => {
    const result = computeAllocation([
      r('a1', AssetCategory.VEHICLE, 10000, 500),
      r('a2', AssetCategory.HOME, -5000, Number.NaN),
    ]);

    expect(result.totalValue).toBe(10000);
    expect(result.totalMonthlyCost).toBe(500);
    expect(result.excludedCount).toBe(1);
    expect(result.excludedMonthlyCost).toBe(0);
  });

  test('最烧钱的分类看月成本，不看价值', () => {
    const result = computeAllocation([
      r('a1', AssetCategory.VEHICLE, 300000, 500),
      r('a2', AssetCategory.HOME, 100000, 3000),
    ]);

    expect(result.byCategory[0].category).toBe(AssetCategory.VEHICLE);
    expect(result.topCostCategory).toBe(AssetCategory.HOME);
  });

  test('一点成本都没有时，不给最烧钱分类', () => {
    const result = computeAllocation([r('a1', AssetCategory.VEHICLE, 10000, 0)]);
    expect(result.costSharesAvailable).toBe(false);
    expect(result.topCostCategory).toBeNull();
  });
});

describe('从资产列表构建计算行', () => {
  test('退役和已售的资产不算进占比', () => {
    const assets = [
      makeAsset({ id: 'active' }),
      makeAsset({ id: 'retired', status: AssetStatus.RETIRED }),
      makeAsset({ id: 'sold', status: AssetStatus.SOLD }),
    ];

    const rows = buildAllocationRows(assets, new Map(), new Map());
    expect(rows.map((x) => x.assetId)).toEqual(['active']);
  });

  test('没开估值追踪的资产当作没估值', () => {
    const assets = [makeAsset({ id: 'a1', valuationTracking: false, currentValuation: 5000 })];
    const rows = buildAllocationRows(assets, new Map([['a1', 8000]]), new Map());

    expect(rows).toHaveLength(1);
    expect(rows[0].value).toBeNull();
  });

  test('估值优先用最新快照，没有再退回 currentValuation', () => {
    const assets = [
      makeAsset({ id: 'withHistory', currentValuation: 6000 }),
      makeAsset({ id: 'onlyCurrent', currentValuation: 4000 }),
      makeAsset({ id: 'nothing', currentValuation: null }),
    ];
    const latestValuations = new Map([['withHistory', 7500]]);

    const rows = buildAllocationRows(assets, latestValuations, new Map());
    expect(rows[0].value).toBe(7500);
    expect(rows[1].value).toBe(4000);
    expect(rows[2].value).toBeNull();
  });

  test('月成本两种入参都认：纯数字和 HoldingCostResult', () => {
    const assets = [makeAsset({ id: 'a1' }), makeAsset({ id: 'a2' })];
    const costs = new Map<string, number | HoldingCostResult>([
      ['a1', 300],
      ['a2', costResult(1200)],
    ]);

    const rows = buildAllocationRows(assets, new Map(), costs);
    expect(rows[0].monthlyCost).toBe(300);
    expect(rows[1].monthlyCost).toBe(1200);
  });

  test('整条链路跑一遍，结果和总览页口径一致', () => {
    const assets = [
      makeAsset({ id: 'a1', category: AssetCategory.VEHICLE, currentValuation: 200000 }),
      makeAsset({
        id: 'a2',
        category: AssetCategory.HOME,
        valuationTracking: false,
        currentValuation: 90000,
      }),
    ];

    const rows = buildAllocationRows(assets, new Map(), new Map([['a1', 2000]]));
    const result = computeAllocation(rows);

    expect(result.totalValue).toBe(200000);
    expect(result.byCategory[0].valueShare).toBe(100);
    expect(result.excludedCount).toBe(1);
    expect(AllocationCalculator.computeAllocation).toBe(computeAllocation);
  });
});
