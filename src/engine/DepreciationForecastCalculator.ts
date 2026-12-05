/**
 * WorthBase (家底) - Depreciation Forecast Calculator (REQ-3.1 / REQ-3.2)
 *
 * 纯同步引擎，三个职责：
 *
 * 1. **价值曲线**：按资产的折旧策略（或 REQ-3.2 的自定义年折旧率）预测未来
 *    每个月的价值。策略曲线只对「预期寿命 / 残值」两种分摊有定义；
 *    「不分摊」价值恒定；「简单线性」本身不定义价值曲线 → 需要用户设置
 *    自定义折旧率或手动修正估值后才能预测（这正是 REQ-3.2 的入口）。
 *
 * 2. **累计持有成本外推**：当前累计持有成本 + 当前月度持有成本 × 月数。
 *    外推假设未来月度成本保持不变（近似口径，与持有成本计算同源）。
 *
 * 3. **出售窗口建议**（解决 Q5「25% 用户卖得太晚」）：
 *    - 价值悬崖月 cliffMonth：价值跌破「悬崖线」的第一个月，
 *      悬崖线 = max(锚点值 × 30%, 策略残值)。
 *    - 成本反超月 costOverValueMonth：累计持有成本首次超过届时剩余价值的月份。
 *    - 价值只要在下跌（严格递减）→ 建议出售（sell-by），窗口终点取两个信号中更早者；
 *      价值恒定 → 无出售压力（no-pressure）。
 *
 * **锚点规则（REQ-3.2 的核心）**：手动估值优先 —— 最新估值记录 >
 * assets.current_valuation > 策略推算值。用户按二手行情修正估值后，
 * 预测曲线自动从修正值重新锚定，不需要改购入价或摊销参数。
 */

import { AmortizationType } from '@/types/enums';
import { monthsBetween } from './strategies/AmortizationStrategy';
import { addMonths } from '@/utils/months';
import type {
  Asset,
  DepreciationForecast,
  DepreciationForecastPoint,
  DepreciationValueModel,
  SellWindowAdvice,
} from '@/types/models';

/** 出售窗口的输入：由调用方注入持有成本与手动估值，引擎不碰数据库 */
export interface DepreciationForecastInput {
  asset: Asset;
  /** 最新的手动估值记录（估值历史最后一条）；null = 尚未记录过估值 */
  latestValuation: number | null;
  /** 当前月度持有成本（HoldingCostResult.monthlyTotal） */
  monthlyCost: number;
  /** 当前累计持有成本（HoldingCostResult.accumulatedTotal） */
  accumulatedCost: number;
  /** 预测月数（默认 24） */
  horizonMonths?: number;
  /** 当前月份（YYYY-MM）；默认由 now 推导 */
  currentMonth?: string;
  /** 计算锚点所用「今天」，默认 new Date() */
  now?: Date;
}

/** 价值悬崖线 = 锚点值 × 30%（与策略残值取高者），跌破即进入「卖不出好价」区间 */
export const CLIFF_RATIO = 0.3;

/** 默认预测月数（2 年） */
export const DEFAULT_HORIZON_MONTHS = 24;

/** 归一化自定义年折旧率：非法值（null/≤0/≥1/NaN）一律回落 null（视为未设置） */
export function normalizeDepreciationRate(rate: number | null | undefined): number | null {
  if (rate === null || rate === undefined || !isFinite(rate)) return null;
  if (rate <= 0 || rate >= 1) return null;
  return rate;
}

/** 分辨资产当前使用哪种价值模型（REQ-3.1 的「按折旧策略预测」） */
export function resolveValueModel(asset: Asset): DepreciationValueModel {
  if (normalizeDepreciationRate(asset.annualDepreciationRate) !== null) {
    return 'custom-rate';
  }
  switch (asset.amortizationType) {
    case AmortizationType.EXPECTED_LIFESPAN:
      return 'linear-to-zero';
    case AmortizationType.RESIDUAL_VALUE:
      return 'linear-to-residual';
    case AmortizationType.NO_AMORTIZATION:
      return 'flat';
    case AmortizationType.SIMPLE_LINEAR:
    default:
      // 简单线性只定义成本分摊，不定义价值曲线
      return 'unavailable';
  }
}

/** 策略推算的当前价值（未做任何手动修正时的锚点值） */
export function getStrategyCurrentValue(asset: Asset, now: Date = new Date()): number {
  const purchase = asset.purchasePrice;
  if (purchase <= 0) return 0;

  switch (asset.amortizationType) {
    case AmortizationType.EXPECTED_LIFESPAN: {
      const lifespan = asset.expectedLifespanMonths;
      if (!lifespan || lifespan <= 0) return purchase;
      const monthsHeld = monthsBetween(asset.purchaseDate, now);
      return purchase * Math.max(0, 1 - monthsHeld / lifespan);
    }
    case AmortizationType.RESIDUAL_VALUE: {
      const residual = Math.max(0, asset.residualValue ?? 0);
      const lifespan = asset.expectedLifespanMonths;
      if (!lifespan || lifespan <= 0) return residual;
      const depreciable = purchase - residual;
      if (depreciable <= 0) return residual;
      const monthsHeld = monthsBetween(asset.purchaseDate, now);
      return residual + depreciable * Math.max(0, 1 - monthsHeld / lifespan);
    }
    case AmortizationType.NO_AMORTIZATION:
    case AmortizationType.SIMPLE_LINEAR:
    default:
      // 这两种策略不定义价值衰减：价值按购入价（手动估值存在时会被锚点覆盖）
      return purchase;
  }
}

/** 预测第 monthOffset 个月（0 = 本月）的资产价值；模型不可用时返回 null */
export function projectValue(
  asset: Asset,
  anchorValue: number,
  monthOffset: number,
  model: DepreciationValueModel,
  now: Date = new Date()
): number | null {
  if (monthOffset < 0) monthOffset = 0;

  switch (model) {
    case 'custom-rate': {
      const rate = normalizeDepreciationRate(asset.annualDepreciationRate);
      if (rate === null) return anchorValue;
      // 指数衰减：每月按 (1 − rate) 的 1/12 次方折减
      return anchorValue * Math.pow(1 - rate, monthOffset / 12);
    }
    case 'linear-to-zero': {
      const lifespan = asset.expectedLifespanMonths;
      if (!lifespan || lifespan <= 0) return anchorValue;
      const monthsHeld = monthsBetween(asset.purchaseDate, now);
      const remaining = lifespan - monthsHeld;
      if (remaining <= 0) return 0;
      return anchorValue * Math.max(0, 1 - monthOffset / remaining);
    }
    case 'linear-to-residual': {
      const floor = Math.max(0, asset.residualValue ?? 0);
      const lifespan = asset.expectedLifespanMonths;
      if (!lifespan || lifespan <= 0) return Math.max(floor, anchorValue);
      const monthsHeld = monthsBetween(asset.purchaseDate, now);
      const remaining = lifespan - monthsHeld;
      if (remaining <= 0) return floor;
      const depreciable = Math.max(0, anchorValue - floor);
      return Math.max(floor, anchorValue - depreciable * Math.min(1, monthOffset / remaining));
    }
    case 'flat':
      return anchorValue;
    case 'unavailable':
    default:
      return null;
  }
}

/** 生成逐月预测点（含 offset 0 的本月） */
function buildPoints(
  asset: Asset,
  model: DepreciationValueModel,
  anchorValue: number,
  monthlyCost: number,
  accumulatedCost: number,
  horizonMonths: number,
  currentMonth: string,
  now: Date
): DepreciationForecastPoint[] {
  const points: DepreciationForecastPoint[] = [];
  for (let m = 0; m <= horizonMonths; m++) {
    const projected = projectValue(asset, anchorValue, m, model, now);
    const cumulativeCost = accumulatedCost + monthlyCost * m;
    points.push({
      monthOffset: m,
      month: addMonths(currentMonth, m),
      projectedValue: projected,
      cumulativeCost,
      // 前瞻净值：届时价值 − 期间的持有成本。无价值曲线时退化为「− 累计成本」，
      // 仅用于拐点判断，不用于展示。
      forwardNet: (projected ?? 0) - monthlyCost * m,
    });
  }
  return points;
}

/** 计算出售窗口建议 */
function buildSellWindow(
  asset: Asset,
  model: DepreciationValueModel,
  anchorValue: number,
  monthlyCost: number,
  accumulatedCost: number,
  points: DepreciationForecastPoint[]
): SellWindowAdvice {
  if (model === 'unavailable') {
    return {
      kind: 'unavailable',
      cliffMonth: null,
      costOverValueMonth: null,
      windowStart: null,
      windowEnd: null,
    };
  }

  // 价值严格下跌 → 有出售压力；价值恒定 → 无压力（成本侧信号仍单独给出）
  const strictlyDecreasing = points.some((p) => p.projectedValue !== null && p.projectedValue < anchorValue);

  // 价值悬崖：跌破 max(锚点 × 30%, 策略残值) 的第一个月
  let cliffMonth: number | null = null;
  if (strictlyDecreasing) {
    const residualFloor = asset.amortizationType === AmortizationType.RESIDUAL_VALUE
      ? Math.max(0, asset.residualValue ?? 0)
      : 0;
    const cliffLine = Math.max(anchorValue * CLIFF_RATIO, residualFloor);
    for (const p of points) {
      if (p.projectedValue !== null && p.projectedValue <= cliffLine) {
        cliffMonth = p.monthOffset;
        break;
      }
    }
  }

  // 成本反超：累计持有成本首次 ≥ 届时剩余价值的月份。
  // 只在确实存在持有成本时计算（成本为 0 时 0 ≥ 0 是退化情况，无意义）。
  let costOverValueMonth: number | null = null;
  for (const p of points) {
    if (p.projectedValue !== null && p.cumulativeCost > 0 && p.cumulativeCost >= p.projectedValue) {
      costOverValueMonth = p.monthOffset;
      break;
    }
  }

  if (!strictlyDecreasing) {
    return {
      kind: 'no-pressure',
      cliffMonth,
      costOverValueMonth,
      windowStart: null,
      windowEnd: null,
    };
  }

  // 建议出售：价值只会越等越低，起点就是现在；终点取两个「卖晚了」信号中更早的一个
  const bounds = [cliffMonth, costOverValueMonth].filter((m): m is number => m !== null);
  const windowEnd = bounds.length > 0 ? Math.min(...bounds) : null;
  return {
    kind: 'sell-by',
    cliffMonth,
    costOverValueMonth,
    windowStart: 0,
    windowEnd,
  };
}

export const DepreciationForecastCalculator = {
  /**
   * 主入口：纯同步计算折旧预测与出售窗口。
   * 持有成本与手动估值全部由调用方注入，不碰数据库、可直接单测。
   */
  computeForecast(input: DepreciationForecastInput): DepreciationForecast {
    const { asset } = input;
    const now = input.now ?? new Date();
    const horizonMonths = Math.max(1, input.horizonMonths ?? DEFAULT_HORIZON_MONTHS);
    const monthlyCost = Math.max(0, input.monthlyCost || 0);
    const accumulatedCost = Math.max(0, input.accumulatedCost || 0);
    const currentMonth =
      input.currentMonth ??
      now.toISOString().substring(0, 7);

    const model = resolveValueModel(asset);
    const strategyValue = getStrategyCurrentValue(asset, now);
    // 锚点优先级：最新手动估值 > 资产当前估值 > 策略推算值（REQ-3.2）
    const anchorValue =
      input.latestValuation ??
      asset.currentValuation ??
      strategyValue;

    const points = buildPoints(
      asset, model, anchorValue, monthlyCost, accumulatedCost,
      horizonMonths, currentMonth, now
    );
    const sellWindow = buildSellWindow(
      asset, model, anchorValue, monthlyCost, accumulatedCost, points
    );

    return {
      model,
      anchorValue,
      strategyValue,
      horizonMonths,
      points,
      sellWindow,
    };
  },

  /** 预测某个未来月份的价值（无曲线时返回 null） */
  forecastValueAt(asset: Asset, anchorValue: number, monthOffset: number, now: Date = new Date()): number | null {
    return projectValue(asset, anchorValue, monthOffset, resolveValueModel(asset), now);
  },
};
