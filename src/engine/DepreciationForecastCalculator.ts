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

export interface DepreciationForecastInput {
  asset: Asset;
  latestValuation: number | null;
  monthlyCost: number;
  accumulatedCost: number;
  horizonMonths?: number;
  currentMonth?: string;
  now?: Date;
}

export const CLIFF_RATIO = 0.3;

export const DEFAULT_HORIZON_MONTHS = 24;

export function normalizeDepreciationRate(rate: number | null | undefined): number | null {
  if (rate === null || rate === undefined || !isFinite(rate)) return null;
  if (rate <= 0 || rate >= 1) return null;
  return rate;
}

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
      return 'unavailable';
  }
}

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
      return purchase;
  }
}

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
      forwardNet: (projected ?? 0) - monthlyCost * m,
    });
  }
  return points;
}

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

  const strictlyDecreasing = points.some((p) => p.projectedValue !== null && p.projectedValue < anchorValue);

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

  forecastValueAt(asset: Asset, anchorValue: number, monthOffset: number, now: Date = new Date()): number | null {
    return projectValue(asset, anchorValue, monthOffset, resolveValueModel(asset), now);
  },
};
