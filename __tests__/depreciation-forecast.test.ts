/// <reference types="jest" />

/**
 * WorthBase (家底) - REQ-3 折旧预测与出售窗口 Tests
 *
 * 覆盖：
 *  - REQ-3.1 价值模型解析与各折旧策略的未来价值曲线
 *  - REQ-3.1 累计持有成本外推 + 出售窗口（价值悬崖 / 成本反超）
 *  - REQ-3.2 手动估值修正的锚点优先级（手动估值 > currentValuation > 策略推算）
 *  - REQ-3.2 自定义年折旧率（指数衰减、非法值回落）
 *  - annual_depreciation_rate 的仓储 round-trip
 *  - migration v13 从 v12 老库升级（加列、幂等、老数据无损）
 */

import initSqlJs from 'sql.js';

// Mutable holder so the mocked getDatabase can access the current DB instance.
const dbHolder: { current: any } = { current: null };

jest.mock('@/db/client', () => ({
  getDatabase: () => {
    if (!dbHolder.current) throw new Error('Database not initialized');
    return dbHolder.current;
  },
  initDatabase: jest.fn(async () => dbHolder.current),
  closeDatabase: jest.fn(async () => { dbHolder.current = null; }),
  generateId: () => {
    const timestamp = Date.now().toString(36);
    const random = Math.random().toString(36).substring(2, 10);
    return `${timestamp}-${random}`;
  },
}));

import { AssetRepository } from '@/db/asset-repository';
import { runMigrations, getDbVersion } from '@/db/migrations';
import {
  DepreciationForecastCalculator,
  normalizeDepreciationRate,
  resolveValueModel,
  getStrategyCurrentValue,
  CLIFF_RATIO,
} from '@/engine/DepreciationForecastCalculator';
import { AmortizationType, AssetCategory, AssetStatus } from '@/types/enums';
import type { Asset } from '@/types/models';
import { initMockDatabase, resetMockDatabase } from './helpers/mock-database';

// 固定「今天」避免测试依赖真实时钟：2026-01-14（相对 2025-01-15 持有 12 个月）
const NOW = new Date('2026-01-14T00:00:00Z');

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: 'test-asset',
    name: '测试资产',
    category: AssetCategory.ELECTRONICS,
    purchaseDate: '2025-01-15',
    purchasePrice: 12000,
    amortizationType: AmortizationType.EXPECTED_LIFESPAN,
    expectedLifespanMonths: 36,
    residualValue: null,
    valuationTracking: false,
    currentValuation: null,
    usageTracking: false,
    initialUseCount: 0,
    status: AssetStatus.ACTIVE,
    sellDate: null,
    sellPrice: null,
    weightGrams: null,
    imagePath: null,
    icon: null,
    annualDepreciationRate: null,
    createdAt: '2025-01-15T00:00:00Z',
    updatedAt: '2025-01-15T00:00:00Z',
    ...overrides,
  };
}

beforeAll(async () => {
  dbHolder.current = await initMockDatabase();
});

afterAll(async () => {
  await resetMockDatabase();
});

// ─── 价值模型解析 ───
describe('resolveValueModel', () => {
  test('自定义年折旧率优先于摊销策略', () => {
    const asset = makeAsset({ amortizationType: AmortizationType.EXPECTED_LIFESPAN, annualDepreciationRate: 0.2 });
    expect(resolveValueModel(asset)).toBe('custom-rate');
  });

  test('预期寿命 → linear-to-zero', () => {
    expect(resolveValueModel(makeAsset())).toBe('linear-to-zero');
  });

  test('残值分摊 → linear-to-residual', () => {
    expect(resolveValueModel(makeAsset({ amortizationType: AmortizationType.RESIDUAL_VALUE, residualValue: 2000 })))
      .toBe('linear-to-residual');
  });

  test('不分摊 → flat', () => {
    expect(resolveValueModel(makeAsset({ amortizationType: AmortizationType.NO_AMORTIZATION }))).toBe('flat');
  });

  test('简单线性（无自定义率）→ unavailable', () => {
    expect(resolveValueModel(makeAsset({ amortizationType: AmortizationType.SIMPLE_LINEAR }))).toBe('unavailable');
  });
});

describe('normalizeDepreciationRate', () => {
  test('合法值原样返回', () => {
    expect(normalizeDepreciationRate(0.15)).toBe(0.15);
  });

  test('null / undefined / NaN / ≤0 / ≥1 全部回落 null', () => {
    expect(normalizeDepreciationRate(null)).toBeNull();
    expect(normalizeDepreciationRate(undefined)).toBeNull();
    expect(normalizeDepreciationRate(NaN)).toBeNull();
    expect(normalizeDepreciationRate(0)).toBeNull();
    expect(normalizeDepreciationRate(-0.1)).toBeNull();
    expect(normalizeDepreciationRate(1)).toBeNull();
    expect(normalizeDepreciationRate(1.5)).toBeNull();
  });
});

// ─── 策略推算的当前价值 ───
describe('getStrategyCurrentValue', () => {
  test('预期寿命：线性衰减到 0', () => {
    // 持有 12/36 个月 → 12000 × (1 − 12/36) = 8000
    expect(getStrategyCurrentValue(makeAsset(), NOW)).toBeCloseTo(8000, 5);
  });

  test('预期寿命已耗尽 → 0', () => {
    expect(
      getStrategyCurrentValue(makeAsset({ purchaseDate: '2023-01-15' }), NOW)
    ).toBe(0);
  });

  test('残值分摊：线性衰减到残值', () => {
    const asset = makeAsset({ amortizationType: AmortizationType.RESIDUAL_VALUE, residualValue: 2000 });
    // 2000 + 10000 × (1 − 12/36) = 8666.67
    expect(getStrategyCurrentValue(asset, NOW)).toBeCloseTo(8666.6667, 2);
  });

  test('不分摊：价值保持购入价', () => {
    expect(getStrategyCurrentValue(makeAsset({ amortizationType: AmortizationType.NO_AMORTIZATION }), NOW)).toBe(12000);
  });
});

// ─── REQ-3.1 价值曲线 ───
describe('DepreciationForecastCalculator.computeForecast — value curves', () => {
  test('预期寿命：从锚点线性衰减到 0（剩余 24 个月）', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset(),
      latestValuation: null,
      monthlyCost: 0,
      accumulatedCost: 0,
      horizonMonths: 24,
      now: NOW,
    });

    expect(forecast.model).toBe('linear-to-zero');
    expect(forecast.anchorValue).toBeCloseTo(8000, 5);
    expect(forecast.strategyValue).toBeCloseTo(8000, 5);
    expect(forecast.points).toHaveLength(25);
    expect(forecast.points[0].projectedValue).toBeCloseTo(8000, 5);
    expect(forecast.points[6].projectedValue).toBeCloseTo(6000, 5);
    expect(forecast.points[12].projectedValue).toBeCloseTo(4000, 5);
    expect(forecast.points[24].projectedValue).toBe(0);
  });

  test('残值分摊：衰减到残值后保持残值', () => {
    const asset = makeAsset({ amortizationType: AmortizationType.RESIDUAL_VALUE, residualValue: 2000 });
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset, latestValuation: null, monthlyCost: 0, accumulatedCost: 0,
      horizonMonths: 30, now: NOW,
    });

    expect(forecast.model).toBe('linear-to-residual');
    expect(forecast.anchorValue).toBeCloseTo(8666.6667, 2);
    expect(forecast.points[24].projectedValue).toBeCloseTo(2000, 5);
    expect(forecast.points[30].projectedValue).toBeCloseTo(2000, 5);
  });

  test('不分摊：价值恒定', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset({ amortizationType: AmortizationType.NO_AMORTIZATION }),
      latestValuation: null, monthlyCost: 0, accumulatedCost: 0,
      horizonMonths: 24, now: NOW,
    });

    expect(forecast.model).toBe('flat');
    for (const p of forecast.points) {
      expect(p.projectedValue).toBe(12000);
    }
  });

  test('自定义年折旧率：指数衰减（REQ-3.2）', () => {
    const asset = makeAsset({ annualDepreciationRate: 0.12 });
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset, latestValuation: null, monthlyCost: 0, accumulatedCost: 0,
      horizonMonths: 24, now: NOW,
    });

    expect(forecast.model).toBe('custom-rate');
    // anchor = 策略值 8000；12 个月后 = 8000 × 0.88
    expect(forecast.points[12].projectedValue).toBeCloseTo(7040, 5);
    // 24 个月后 = 8000 × 0.88²
    expect(forecast.points[24].projectedValue).toBeCloseTo(8000 * 0.88 * 0.88, 5);
  });

  test('简单线性且无自定义率：价值不可预测，成本仍可预测', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset({ amortizationType: AmortizationType.SIMPLE_LINEAR }),
      latestValuation: null, monthlyCost: 300, accumulatedCost: 900,
      horizonMonths: 6, now: NOW,
    });

    expect(forecast.model).toBe('unavailable');
    expect(forecast.sellWindow.kind).toBe('unavailable');
    for (const p of forecast.points) {
      expect(p.projectedValue).toBeNull();
    }
    // 成本外推不受影响：900 + 300 × 6 = 2700
    expect(forecast.points[6].cumulativeCost).toBe(2700);
  });
});

// ─── REQ-3.2 锚点优先级 ───
describe('anchor priority (manual valuation wins)', () => {
  const base = {
    monthlyCost: 0,
    accumulatedCost: 0,
    horizonMonths: 12,
    now: NOW,
  };

  test('最新估值记录 > currentValuation > 策略推算值', () => {
    const asset = makeAsset({ currentValuation: 6000 });

    const withLatest = DepreciationForecastCalculator.computeForecast({
      asset, ...base, latestValuation: 5000,
    });
    expect(withLatest.anchorValue).toBe(5000);
    expect(withLatest.points[12].projectedValue).toBeCloseTo(5000 * (1 - 12 / 24), 5);

    const withoutLatest = DepreciationForecastCalculator.computeForecast({
      asset, ...base, latestValuation: null,
    });
    expect(withoutLatest.anchorValue).toBe(6000);

    const withoutBoth = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset(), ...base, latestValuation: null,
    });
    expect(withoutBoth.anchorValue).toBeCloseTo(8000, 5);
  });

  test('修正估值后曲线从新锚点重新计算（预期寿命模型）', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset(),
      ...base,
      latestValuation: 3000,
    });
    // 剩余 24 个月，12 个月后 = 3000 × (1 − 12/24) = 1500
    expect(forecast.points[12].projectedValue).toBeCloseTo(1500, 5);
  });
});

// ─── REQ-3.1 累计持有成本与出售窗口 ───
describe('cumulative cost & sell window', () => {
  test('累计成本外推 = 累计已发生 + 月度成本 × 月数', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset(),
      latestValuation: null, monthlyCost: 100, accumulatedCost: 1000,
      horizonMonths: 6, now: NOW,
    });
    expect(forecast.points[0].cumulativeCost).toBe(1000);
    expect(forecast.points[6].cumulativeCost).toBe(1600);
  });

  test('sell-by：价值悬崖月 = 跌破锚点 30% 的第一个月', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset(),
      latestValuation: null, monthlyCost: 0, accumulatedCost: 0,
      horizonMonths: 24, now: NOW,
    });

    expect(forecast.sellWindow.kind).toBe('sell-by');
    // 8000 × (1 − m/24) ≤ 2400 → m = 17
    expect(forecast.sellWindow.cliffMonth).toBe(17);
    // 无持有成本 → 无成本反超月
    expect(forecast.sellWindow.costOverValueMonth).toBeNull();
    expect(forecast.sellWindow.windowStart).toBe(0);
    expect(forecast.sellWindow.windowEnd).toBe(17);
  });

  test('sell-by：窗口终点取价值悬崖与成本反超中更早的一个', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset(),
      latestValuation: null, monthlyCost: 400, accumulatedCost: 0,
      horizonMonths: 24, now: NOW,
    });

    // 成本反超：400m ≥ 8000(1 − m/24) → m = 11；悬崖 m = 17
    expect(forecast.sellWindow.costOverValueMonth).toBe(11);
    expect(forecast.sellWindow.cliffMonth).toBe(17);
    expect(forecast.sellWindow.windowEnd).toBe(11);
  });

  test('残值资产的悬崖线取 max(锚点 × 30%, 残值)', () => {
    // 残值 2000 < 锚点 8666.67 × 30% = 2600 → 悬崖线 2600
    const asset = makeAsset({ amortizationType: AmortizationType.RESIDUAL_VALUE, residualValue: 2000 });
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset, latestValuation: null, monthlyCost: 0, accumulatedCost: 0,
      horizonMonths: 24, now: NOW,
    });

    // 2000 + 6666.67(1 − m/24) ≤ 2600 → m = 22
    expect(forecast.sellWindow.cliffMonth).toBe(22);
  });

  test('no-pressure：价值恒定且无成本时无需出售', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset({ amortizationType: AmortizationType.NO_AMORTIZATION }),
      latestValuation: null, monthlyCost: 0, accumulatedCost: 0,
      horizonMonths: 24, now: NOW,
    });

    expect(forecast.sellWindow.kind).toBe('no-pressure');
    expect(forecast.sellWindow.cliffMonth).toBeNull();
    expect(forecast.sellWindow.windowStart).toBeNull();
    expect(forecast.sellWindow.windowEnd).toBeNull();
  });

  test('no-pressure：价值恒定但持有成本会反超（成本侧提示仍在）', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset({ amortizationType: AmortizationType.NO_AMORTIZATION }),
      latestValuation: null, monthlyCost: 500, accumulatedCost: 0,
      horizonMonths: 24, now: NOW,
    });

    expect(forecast.sellWindow.kind).toBe('no-pressure');
    // 500m ≥ 12000 → m = 24
    expect(forecast.sellWindow.costOverValueMonth).toBe(24);
  });

  test('月份标签按月推进', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset(),
      latestValuation: null, monthlyCost: 0, accumulatedCost: 0,
      horizonMonths: 3, currentMonth: '2026-01', now: NOW,
    });
    expect(forecast.points.map((p) => p.month)).toEqual([
      '2026-01', '2026-02', '2026-03', '2026-04',
    ]);
  });

  test('horizonMonths 最小为 1；负的月度成本按 0 处理', () => {
    const forecast = DepreciationForecastCalculator.computeForecast({
      asset: makeAsset(),
      latestValuation: null, monthlyCost: -50, accumulatedCost: -100,
      horizonMonths: 0, now: NOW,
    });
    expect(forecast.points).toHaveLength(2);
    expect(forecast.points[1].cumulativeCost).toBe(0);
  });
});

// ─── annual_depreciation_rate 仓储 round-trip ───
describe('AssetRepository.annualDepreciationRate', () => {
  test('create / getById / update round-trip', async () => {
    const created = await AssetRepository.create({
      ...makeAsset(),
      annualDepreciationRate: 0.15,
    });

    const fetched = await AssetRepository.getById(created.id);
    expect(fetched?.annualDepreciationRate).toBe(0.15);

    await AssetRepository.update(created.id, { annualDepreciationRate: null });
    const afterClear = await AssetRepository.getById(created.id);
    expect(afterClear?.annualDepreciationRate).toBeNull();

    await AssetRepository.update(created.id, { annualDepreciationRate: 0.08 });
    const afterSet = await AssetRepository.getById(created.id);
    expect(afterSet?.annualDepreciationRate).toBe(0.08);
  });
});

// ─── migration v13：v12 老库升级 ───
describe('migration v13', () => {
  /** 最小 SQLiteDatabase 适配器，直接跑在裸 sql.js 上 */
  function adapter(raw: any) {
    return {
      async execAsync(sql: string) { raw.run(sql); },
      async runAsync(sql: string, ...params: (string | number | null)[]) { raw.run(sql, params as never); },
      async getFirstAsync<T>(sql: string, ...params: (string | number | null)[]): Promise<T | null> {
        const stmt = raw.prepare(sql);
        try {
          stmt.bind(params as never);
          return stmt.step() ? (stmt.getAsObject() as T) : null;
        } finally { stmt.free(); }
      },
      async getAllAsync<T>(sql: string, ...params: (string | number | null)[]): Promise<T[]> {
        const stmt = raw.prepare(sql);
        try {
          stmt.bind(params as never);
          const out: T[] = [];
          while (stmt.step()) out.push(stmt.getAsObject() as T);
          return out;
        } finally { stmt.free(); }
      },
    } as any;
  }

  /** 构造一个 v12 状态的 assets 表（无 annual_depreciation_rate 列） */
  function makeV12Database(raw: any) {
    raw.run(`
      CREATE TABLE assets (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        category TEXT NOT NULL,
        purchase_date TEXT NOT NULL,
        purchase_price REAL NOT NULL,
        amortization_type TEXT NOT NULL,
        expected_lifespan_months INTEGER,
        residual_value REAL,
        valuation_tracking INTEGER NOT NULL DEFAULT 0,
        current_valuation REAL,
        usage_tracking INTEGER NOT NULL DEFAULT 0,
        initial_use_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        sell_date TEXT,
        sell_price REAL,
        weight_grams REAL,
        image_path TEXT,
        icon TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE db_version (
        version INTEGER PRIMARY KEY NOT NULL,
        description TEXT,
        applied_at TEXT NOT NULL
      );
    `);
    for (let v = 1; v <= 12; v++) {
      raw.run(`INSERT INTO db_version (version, description, applied_at) VALUES (${v}, 'v${v}', '2026-01-01T00:00:00Z');`);
    }
    raw.run(`INSERT INTO assets (id, name, category, purchase_date, purchase_price, amortization_type,
             valuation_tracking, current_valuation, status, created_at, updated_at)
             VALUES ('old-1', '老手机', 'electronics', '2024-01-01', 6999, 'simple_linear',
             1, 2100, 'active', '2024-01-01T00:00:00Z', '2024-01-01T00:00:00Z');`);
  }

  test('v12 → v13：加列、老数据无损', async () => {
    const SQL = await initSqlJs();
    const raw = new SQL.Database();
    makeV12Database(raw);

    await runMigrations(adapter(raw));

    expect(await getDbVersion(adapter(raw))).toBe(13);

    const rows = raw.exec('SELECT id, name, annual_depreciation_rate FROM assets;');
    expect(rows[0].values).toEqual([['old-1', '老手机', null]]);

    raw.close();
  });

  test('v13 迁移自身可重入（列已存在时不再 ALTER）', async () => {
    const SQL = await initSqlJs();
    const raw = new SQL.Database();
    makeV12Database(raw);
    // 模拟上次迁移跑了一半：列已加上，但 db_version 还没记到 13
    raw.run(`ALTER TABLE assets ADD COLUMN annual_depreciation_rate REAL;`);

    await expect(runMigrations(adapter(raw))).resolves.not.toThrow();
    expect(await getDbVersion(adapter(raw))).toBe(13);

    raw.close();
  });
});

// 常量自检：悬崖线比例可读性
describe('constants', () => {
  test('CLIFF_RATIO = 0.3', () => {
    expect(CLIFF_RATIO).toBe(0.3);
  });
});
