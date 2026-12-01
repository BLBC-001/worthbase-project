/// <reference types="jest" />

/**
 * 月报 / 年报汇总的测试
 */

import {
  buildMovers,
  buildPeriodReport,
  buildValuationsAsOf,
  getPeriodRange,
  shiftPeriod,
} from '@/engine/ReportBuilder';
import type { ReportInput } from '@/engine/ReportBuilder';
import { AssetCategory } from '@/types/enums';

function input(overrides: Partial<ReportInput> = {}): ReportInput {
  return {
    period: { kind: 'month', year: 2026, month: 5 },
    trendPoints: [],
    allocation: [],
    monthlyHoldingCost: 0,
    movers: [],
    ...overrides,
  };
}

describe('期间范围', () => {
  test('某个月的起止日期和标签', () => {
    const range = getPeriodRange({ kind: 'month', year: 2026, month: 5 });
    expect(range.startDate).toBe('2026-05-01');
    expect(range.endDate).toBe('2026-05-31');
    expect(range.months).toEqual(['2026-05']);
    expect(range.label).toBe('2026年5月');
  });

  test('闰年的 2 月是 29 天', () => {
    expect(getPeriodRange({ kind: 'month', year: 2024, month: 2 }).endDate).toBe('2024-02-29');
    expect(getPeriodRange({ kind: 'month', year: 2026, month: 2 }).endDate).toBe('2026-02-28');
  });

  test('全年给 12 个月', () => {
    const range = getPeriodRange({ kind: 'year', year: 2026 });
    expect(range.startDate).toBe('2026-01-01');
    expect(range.endDate).toBe('2026-12-31');
    expect(range.months).toHaveLength(12);
    expect(range.label).toBe('2026年');
  });
});

describe('月报汇总', () => {
  test('期初取期间开始前的点，期末取期间内最后的点', () => {
    const report = buildPeriodReport(input({
      trendPoints: [
        { date: '2026-04-20', netWorth: 100000 },
        { date: '2026-05-10', netWorth: 106000 },
        { date: '2026-05-28', netWorth: 112000 },
        { date: '2026-06-03', netWorth: 120000 },
      ],
    }));

    expect(report.openingNetWorth).toBe(100000);
    expect(report.closingNetWorth).toBe(112000);
    expect(report.change).toBe(12000);
    expect(report.changeRate).toBe(12);
    expect(report.hasData).toBe(true);
  });

  test('变化率保留原值，不做四舍五入', () => {
    const report = buildPeriodReport(input({
      trendPoints: [
        { date: '2026-04-30', netWorth: 70000 },
        { date: '2026-05-31', netWorth: 100000 },
      ],
    }));

    expect(report.change).toBe(30000);
    expect(report.changeRate).toBeCloseTo(42.857, 2);
  });

  test('期间没有快照就没有期末值，也不拿旧数据顶上', () => {
    const report = buildPeriodReport(input({
      trendPoints: [{ date: '2026-04-20', netWorth: 100000 }],
      monthlyHoldingCost: 500,
    }));

    expect(report.openingNetWorth).toBe(100000);
    expect(report.closingNetWorth).toBeNull();
    expect(report.change).toBeNull();
    expect(report.changeRate).toBeNull();
    expect(report.hasData).toBe(false);
    expect(report.monthsWithoutData).toEqual(['2026-05']);
  });

  test('期初没有更早的点时，期初为 null', () => {
    const report = buildPeriodReport(input({
      trendPoints: [{ date: '2026-05-15', netWorth: 80000 }],
    }));

    expect(report.openingNetWorth).toBeNull();
    expect(report.closingNetWorth).toBe(80000);
    expect(report.change).toBeNull();
  });

  test('期初是 0 时不给变化率，避免除零', () => {
    const report = buildPeriodReport(input({
      trendPoints: [
        { date: '2026-04-01', netWorth: 0 },
        { date: '2026-05-20', netWorth: 5000 },
      ],
    }));

    expect(report.change).toBe(5000);
    expect(report.changeRate).toBeNull();
  });

  test('持有成本按期间月数折算', () => {
    const monthReport = buildPeriodReport(input({ monthlyHoldingCost: 800 }));
    expect(monthReport.holdingCostTotal).toBe(800);

    const yearReport = buildPeriodReport(input({ monthlyHoldingCost: 800, period: { kind: 'year', year: 2026 } }));
    expect(yearReport.holdingCostTotal).toBe(9600);
  });

  test('期间全是空的，什么都不编', () => {
    const report = buildPeriodReport(input({}));
    expect(report.trend).toHaveLength(1);
    expect(report.trend[0].hasData).toBe(false);
    expect(report.closingNetWorth).toBeNull();
    expect(report.hasData).toBe(false);
  });
});

describe('年报汇总', () => {
  test('12 个月逐月取最后一个点，缺的月份标 no-data', () => {
    const report = buildPeriodReport(input({
      period: { kind: 'year', year: 2026 },
      trendPoints: [
        { date: '2025-12-31', netWorth: 90000 },
        { date: '2026-01-15', netWorth: 95000 },
        { date: '2026-01-30', netWorth: 97000 },
        { date: '2026-03-10', netWorth: 88000 },
        { date: '2026-12-20', netWorth: 150000 },
      ],
    }));

    expect(report.trend).toHaveLength(12);
    expect(report.trend[0]).toEqual({ month: '2026-01', netWorth: 97000, hasData: true });
    expect(report.trend[1]).toEqual({ month: '2026-02', netWorth: null, hasData: false });
    expect(report.trend[11]).toEqual({ month: '2026-12', netWorth: 150000, hasData: true });
    expect(report.monthsWithoutData).toContain('2026-02');
    expect(report.monthsWithoutData).not.toContain('2026-03');
  });

  test('期初期末跨年也算对', () => {
    const report = buildPeriodReport(input({
      period: { kind: 'year', year: 2026 },
      trendPoints: [
        { date: '2025-12-31', netWorth: 90000 },
        { date: '2026-12-31', netWorth: 180000 },
      ],
    }));

    expect(report.openingNetWorth).toBe(90000);
    expect(report.closingNetWorth).toBe(180000);
    expect(report.change).toBe(90000);
    expect(report.changeRate).toBe(100);
  });
});

describe('最大变动项', () => {
  test('按变动绝对值排序，只留前三，没变动的不算', () => {
    const report = buildPeriodReport(input({
      movers: [
        { assetId: 'a', name: '显卡', from: 5000, to: 3000, delta: -2000 },
        { assetId: 'b', name: '相机', from: 8000, to: 9000, delta: 1000 },
        { assetId: 'c', name: '车', from: 100000, to: 95000, delta: -5000 },
        { assetId: 'd', name: '手表', from: 2000, to: 2000, delta: 0 },
        { assetId: 'e', name: '耳机', from: 1000, to: 400, delta: -600 },
      ],
    }));

    expect(report.movers.map((m) => m.name)).toEqual(['车', '显卡', '相机']);
  });

  test('不足三项时有几项给几项', () => {
    const report = buildPeriodReport(input({
      movers: [{ assetId: 'a', name: '显卡', from: 5000, to: 3000, delta: -2000 }],
    }));

    expect(report.movers).toHaveLength(1);
  });

  test('从估值历史算变动：期初前一条对比期间内最后一条', () => {
    const assets = [
      { id: 'a1', name: '相机' },
      { id: 'a2', name: '显卡' },
      { id: 'a3', name: '耳机' },
    ];
    const histories = new Map([
      ['a1', [{ recordedDate: '2026-03-01', valuation: 8000 }, { recordedDate: '2026-05-12', valuation: 7000 }]],
      ['a2', [{ recordedDate: '2026-05-20', valuation: 3000 }]], // 期初没有记录，跳过
      ['a3', [{ recordedDate: '2026-01-01', valuation: 1000 }]], // 期间内没有记录，跳过
    ]);

    const movers = buildMovers(assets, histories, '2026-05-01', '2026-05-31');
    expect(movers).toHaveLength(1);
    expect(movers[0]).toMatchObject({ assetId: 'a1', from: 8000, to: 7000, delta: -1000 });
  });
});

describe('报告里的占比表', () => {
  test('占比原样带出，不在报告层重新算', () => {
    const allocation = [
      { category: AssetCategory.VEHICLE, value: 200000, valueShare: 80, monthlyCost: 1200, costShare: 60 },
      { category: AssetCategory.ELECTRONICS, value: 50000, valueShare: 20, monthlyCost: 800, costShare: 40 },
    ];

    const report = buildPeriodReport(input({ allocation }));
    expect(report.allocation).toEqual(allocation);
  });
});

describe('期间翻页', () => {
  test('往前翻一个月', () => {
    expect(shiftPeriod({ kind: 'month', year: 2026, month: 5 }, -1)).toEqual({
      kind: 'month',
      year: 2026,
      month: 4,
    });
  });

  test('1 月往前翻要退到上一年 12 月', () => {
    expect(shiftPeriod({ kind: 'month', year: 2026, month: 1 }, -1)).toEqual({
      kind: 'month',
      year: 2025,
      month: 12,
    });
  });

  test('12 月往后翻要进到下一年 1 月', () => {
    expect(shiftPeriod({ kind: 'month', year: 2026, month: 12 }, 1)).toEqual({
      kind: 'month',
      year: 2027,
      month: 1,
    });
  });

  test('年报就是年份加减', () => {
    expect(shiftPeriod({ kind: 'year', year: 2026 }, -1)).toEqual({ kind: 'year', year: 2025 });
  });
});

describe('期末时点的资产估值', () => {
  const assets = [
    { id: 'a1', purchasePrice: 5000, valuationTracking: true },
    { id: 'a2', purchasePrice: 2000, valuationTracking: true },
    { id: 'a3', purchasePrice: 900, valuationTracking: false },
  ];
  const histories = new Map([
    [
      'a1',
      [
        { recordedDate: '2026-04-01', valuation: 6000 },
        { recordedDate: '2026-06-10', valuation: 7500 }, // 期末之后，不能拿来用
      ],
    ],
  ]);

  test('取期末之前的最近一条，没记录的回落到购入价', () => {
    const values = buildValuationsAsOf(assets, histories, '2026-05-31');
    expect(values.get('a1')).toBe(6000);
    expect(values.get('a2')).toBe(2000);
  });

  test('不追踪估值的资产不参与', () => {
    const values = buildValuationsAsOf(assets, histories, '2026-05-31');
    expect(values.has('a3')).toBe(false);
  });

  test('期末正好在记录当天也算', () => {
    expect(buildValuationsAsOf(assets, histories, '2026-06-10').get('a1')).toBe(7500);
  });
});
