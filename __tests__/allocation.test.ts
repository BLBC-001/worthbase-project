/// <reference types="jest" />

/**
 * WorthBase (家底) - Allocation Calculator Tests
 * 覆盖：分类聚合、占比合计 100%、未估值排除、零总值、脏数据、行构建规则。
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
    createdAt: '2025-01-01T00:00:00Z',
    updatedAt: '2025-01-01T00:00:00Z',
    ...overrides,
  };
}

function row(
  assetId: string,
  category: AssetCategory | string | null,
  value: number | null,
  monthlyCost = 0
): AllocationAssetRow {
  return { assetId, category, value, monthlyCost };
}

function makeMonthlyCost(monthlyTotal: number): HoldingCostResult {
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

describe('computeAllocation - 分类聚合', () => {
  test('同一分类的资产合并，并按价值降序排列', () => {
    const result = computeAllocation([
      row('a1', AssetCategory.VEHICLE, 100000, 1000),
      row('a2', AssetCategory.ELECTRONICS, 5000, 200),
      row('a3', AssetCategory.VEHICLE, 50000, 500),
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

  test('占比合计恰好 100.0（三个除不尽的分类）', () => {
    const result = computeAllocation([
      row('a1', AssetCategory.VEHICLE, 1),
      row('a2', AssetCategory.HOME, 1),
      row('a3', AssetCategory.LUXURY, 1),
    ]);

    const sum = result.byCategory.reduce((total, c) => total + c.valueShare, 0);
    expect(sum).toBeCloseTo(100, 5);
    // 33.3 × 3 = 99.9，舍入误差补给占比最大（并列时排在最前）的一类
    expect(result.byCategory[0].valueShare).toBe(33.4);
    expect(result.byCategory[1].valueShare).toBe(33.3);
    expect(result.byCategory[2].valueShare).toBe(33.3);
  });

  test('单个分类独占 100.0%', () => {
    const result = computeAllocation([row('a1', AssetCategory.HOME, 250000, 800)]);
    expect(result.byCategory).toHaveLength(1);
    expect(result.byCategory[0].valueShare).toBe(100);
    expect(result.byCategory[0].costShare).toBe(100);
    expect(result.sharesAvailable).toBe(true);
  });

  test('占比保留一位小数', () => {
    const result = computeAllocation([
      row('a1', AssetCategory.VEHICLE, 30000),
      row('a2', AssetCategory.HOME, 70000),
    ]);
    expect(result.byCategory[0].valueShare).toBe(70);
    expect(result.byCategory[1].valueShare).toBe(30);
  });
});

describe('computeAllocation - 异常与边界', () => {
  test('空输入返回空结果，不抛异常', () => {
    const result = computeAllocation([]);
    expect(result.byCategory).toHaveLength(0);
    expect(result.totalValue).toBe(0);
    expect(result.totalMonthlyCost).toBe(0);
    expect(result.sharesAvailable).toBe(false);
    expect(result.costSharesAvailable).toBe(false);
    expect(result.topCostCategory).toBeNull();
    expect(result.excludedCount).toBe(0);
  });

  test('总值为 0 时不给价值占比，但成本占比仍可用', () => {
    const result = computeAllocation([
      row('a1', AssetCategory.VEHICLE, null, 1200),
      row('a2', AssetCategory.HOME, 0, 300),
    ]);

    expect(result.totalValue).toBe(0);
    expect(result.sharesAvailable).toBe(false);
    expect(result.byCategory).toHaveLength(1); // 估值为 0 但有成本 → 仍在成本视图里
    expect(result.byCategory[0].valueShare).toBe(0);
    expect(result.costSharesAvailable).toBe(true);
    expect(result.byCategory[0].costShare).toBe(100);
    expect(result.excludedCount).toBe(1);
    expect(result.excludedMonthlyCost).toBe(1200);
  });

  test('无估值的资产被排除，但计数与月成本单独返回', () => {
    const result = computeAllocation([
      row('a1', AssetCategory.VEHICLE, 200000, 2000),
      row('a2', AssetCategory.HOME, null, 1500),
      row('a3', AssetCategory.LUXURY, null, 300),
    ]);

    expect(result.byCategory).toHaveLength(1);
    expect(result.byCategory[0].value).toBe(200000);
    expect(result.excludedCount).toBe(2);
    expect(result.excludedMonthlyCost).toBe(1800);
    // 被排除的成本不能混进展示口径
    expect(result.totalMonthlyCost).toBe(2000);
  });

  test('未知或缺失分类归入「其他」，价值不被丢弃', () => {
    const result = computeAllocation([
      row('a1', null, 1000),
      row('a2', 'unknown_category', 2000),
      row('a3', AssetCategory.HOME, 7000),
    ]);

    const other = result.byCategory.find((c) => c.category === AssetCategory.OTHER);
    expect(other).toBeDefined();
    expect(other?.value).toBe(3000);
    expect(other?.itemCount).toBe(2);
    expect(result.totalValue).toBe(10000);
  });

  test('脏数据（负价值、NaN 成本）按未估值/0 处理，不污染占比', () => {
    const result = computeAllocation([
      row('a1', AssetCategory.VEHICLE, 10000, 500),
      row('a2', AssetCategory.HOME, -5000, Number.NaN),
    ]);

    expect(result.totalValue).toBe(10000);
    expect(result.totalMonthlyCost).toBe(500);
    expect(result.excludedCount).toBe(1);
    expect(result.excludedMonthlyCost).toBe(0);
  });

  test('topCostCategory 取月成本最高的分类，与价值排序无关', () => {
    const result = computeAllocation([
      row('a1', AssetCategory.VEHICLE, 300000, 500),
      row('a2', AssetCategory.HOME, 100000, 3000),
    ]);

    expect(result.byCategory[0].category).toBe(AssetCategory.VEHICLE); // 价值最高
    expect(result.topCostCategory).toBe(AssetCategory.HOME); // 成本最高
  });

  test('无任何成本时不给出最烧钱分类', () => {
    const result = computeAllocation([row('a1', AssetCategory.VEHICLE, 10000, 0)]);
    expect(result.costSharesAvailable).toBe(false);
    expect(result.topCostCategory).toBeNull();
  });
});

describe('buildAllocationRows - 行构建规则', () => {
  test('只保留 ACTIVE 资产，退役与已售不进占比', () => {
    const assets = [
      makeAsset({ id: 'active' }),
      makeAsset({ id: 'retired', status: AssetStatus.RETIRED }),
      makeAsset({ id: 'sold', status: AssetStatus.SOLD }),
    ];

    const rows = buildAllocationRows(assets, new Map(), new Map());
    expect(rows.map((r) => r.assetId)).toEqual(['active']);
  });

  test('未开启估值追踪的资产 value 为 null（未估值）', () => {
    const assets = [makeAsset({ id: 'a1', valuationTracking: false, currentValuation: 5000 })];
    const rows = buildAllocationRows(assets, new Map([['a1', 8000]]), new Map());

    expect(rows).toHaveLength(1);
    expect(rows[0].value).toBeNull();
  });

  test('估值优先取最新快照，其次 currentValuation，都没有则未估值', () => {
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

  test('月成本同时接受纯数字和 HoldingCostResult 两种映射', () => {
    const assets = [makeAsset({ id: 'a1' }), makeAsset({ id: 'a2' })];
    const costs = new Map<string, number | HoldingCostResult>([
      ['a1', 300],
      ['a2', makeMonthlyCost(1200)],
    ]);

    const rows = buildAllocationRows(assets, new Map(), costs);
    expect(rows[0].monthlyCost).toBe(300);
    expect(rows[1].monthlyCost).toBe(1200);
  });

  test('整条链路：构建行 → 聚合，口径与总览页一致', () => {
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
