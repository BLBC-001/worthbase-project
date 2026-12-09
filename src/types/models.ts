/**
 * WorthBase (家底) - TypeScript Type Models
 * Core data models matching the SQLite database schema.
 */

import type {
  AccountType,
  AmortizationType,
  AssetCategory,
  AssetStatus,
  CashFlowKind,
  ExpenseFrequency,
} from './enums';

/** 账户 - represents a financial account (WeChat, Alipay, bank, etc.) */
export interface Account {
  id: string;
  name: string;
  type: AccountType;
  icon: string | null;
  sortOrder: number;
  /** 账户货币（ISO 4217 代码，如 CNY/HKD/MOP/USD）。余额按此货币换算到基准货币。 */
  currencyCode: string;
  /**
   * 到期日 (YYYY-MM-DD) — 定期存款等未到期前不计入「可用资金」，
   * 到期日当天及之后计入。始终计入净资产。null = 随时可动用。
   * 本金仍由用户手动录入余额快照；App 不计算任何利息。
   */
  maturityDate: string | null;
  /** Soft delete timestamp — null means active */
  deletedAt: string | null;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

/** 余额快照 - a point-in-time record of an account's balance */
export interface BalanceSnapshot {
  id: string;
  accountId: string;
  balance: number;
  snapshotDate: string; // ISO 8601 date (YYYY-MM-DD)
}

/** 实物资产 - a physical asset (car, phone, house, etc.) */
export interface Asset {
  id: string;
  name: string;
  category: AssetCategory;
  purchaseDate: string; // ISO 8601 date
  purchasePrice: number;
  /** Amortization method selected by the user */
  amortizationType: AmortizationType;
  /** Expected lifespan in months (required for EXPECTED_LIFESPAN and RESIDUAL_VALUE) */
  expectedLifespanMonths: number | null;
  /** Estimated residual value (required for RESIDUAL_VALUE) */
  residualValue: number | null;
  /** Whether valuation tracking is enabled */
  valuationTracking: boolean;
  /** Current estimated valuation */
  currentValuation: number | null;
  /** Whether cost-per-use tracking is enabled */
  usageTracking: boolean;
  /** Number of uses before the user started tracking in WorthBase (default 0) */
  initialUseCount: number;
  /** Asset lifecycle status */
  status: AssetStatus;
  /** Sell date (set when status becomes SOLD) */
  sellDate: string | null; // ISO 8601 date
  /** Sell price (set when status becomes SOLD) */
  sellPrice: number | null;
  /** Weight in grams (used for precious metals) */
  weightGrams: number | null;
  /** Path to asset image file (local file system) */
  imagePath: string | null;
  /** Custom Lucide icon name (null = use category default) */
  icon: string | null;
  /**
   * 自定义年折旧率（REQ-3.2），取值范围 (0, 1)，如 0.15 = 每年贬值 15%。
   * null = 不启用自定义率，折旧预测跟随 amortizationType 的策略曲线。
   * 设置后预测值按 `当前锚点值 × (1 − rate)^(月数/12)` 指数衰减，
   * 覆盖策略曲线（策略曲线对 simple_linear 本就没有定义）。
   */
  annualDepreciationRate: number | null;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

/** 经常性支出 - recurring expense attached to an asset (phone bill, insurance, etc.) */
export interface RecurringExpense {
  id: string;
  assetId: string;
  name: string;
  /** Amount per billing period (see frequency); normalized to monthly in calculations */
  amount: number;
  /** Billing frequency: monthly (default), quarterly, or yearly */
  frequency: ExpenseFrequency;
  /** Date from which this expense is effective (YYYY-MM) */
  effectiveFrom: string;
  /** Date until which this expense is effective (YYYY-MM), null = ongoing */
  effectiveTo: string | null;
  /** Reason the expense was ended: manual, retired, sold, or null if ongoing */
  endedReason: 'manual' | 'retired' | 'sold' | null;
  createdAt: string; // ISO 8601
}

/**
 * 家庭现金流 - a household-level recurring cash flow, NOT attached to any asset.
 *
 * Domain boundary (see design.md D4): expenses that belong to an asset (车险、
 * 依附于房产的物业费) live in {@link RecurringExpense} and feed holding cost.
 * This type covers 房租/宽带/人寿险 plus **all** income (月薪/季度奖/年终奖),
 * and feeds the projection and usable-assets calculations. The two are disjoint
 * by construction, so summing both never double-counts.
 */
export interface CashFlow {
  id: string;
  /** Direction: fixed expense or fixed income */
  kind: CashFlowKind;
  name: string;
  /** Amount per billing period (see frequency); normalized to monthly in calculations */
  amount: number;
  /** Billing frequency: monthly (default), quarterly, or yearly */
  frequency: ExpenseFrequency;
  /** Date from which this cash flow is effective (YYYY-MM) */
  effectiveFrom: string;
  /** Date until which this cash flow is effective (YYYY-MM), null = ongoing */
  effectiveTo: string | null;
  note: string | null;
  createdAt: string; // ISO 8601
}

/** 一次性维护 - one-time maintenance record (repair, battery replacement, etc.) */
export interface MaintenanceRecord {
  id: string;
  assetId: string;
  name: string;
  amount: number;
  date: string; // ISO 8601 date
  /** If true, cost is spread over remaining holding months; if false, recorded only */
  amortize: boolean;
  createdAt: string; // ISO 8601
}

/** 估值历史 - historical valuation record for an asset */
export interface ValuationHistory {
  id: string;
  assetId: string;
  valuation: number;
  recordedDate: string; // ISO 8601 date
}

/** 使用记录 - a single usage event for cost-per-use tracking */
export interface UsageRecord {
  id: string;
  assetId: string;
  usedAt: string; // ISO 8601 date (YYYY-MM-DD)
  note: string | null;
  createdAt: string; // ISO 8601
}

/** 应用设置 - key-value settings store */
export interface Settings {
  id: string;
  key: string;
  /** JSON-encoded value */
  value: string;
}

// ──────────────────────────────────────────────
// Computed Types (not stored in DB, calculated at runtime)
// ──────────────────────────────────────────────

/** 持有成本计算结果 - the result of holding cost calculation for an asset */
export interface HoldingCostResult {
  /** Monthly amortization cost */
  monthlyAmortization: number;
  /** Monthly recurring expenses total */
  monthlyRecurring: number;
  /** Monthly amortized maintenance cost */
  monthlyMaintenance: number;
  /** Total monthly holding cost (amortization + recurring + maintenance) */
  monthlyTotal: number;
  /** Daily average holding cost (monthlyTotal ÷ 30) */
  dailyAverage: number;
  /** Accumulated cost since purchase */
  accumulatedTotal: number;
  /** Remaining unamortized purchase cost */
  remainingUnamortized: number;
}

/** 卖出结算 - settlement result when an asset is sold */
export interface SettlementResult {
  purchasePrice: number;
  sellPrice: number;
  /** Depreciation = purchasePrice - sellPrice (can be negative if appreciated) */
  depreciation: number;
  /** Total accumulated recurring expenses */
  accumulatedRecurring: number;
  /** Total accumulated maintenance costs */
  accumulatedMaintenance: number;
  /** Accumulated amortization — informational only, NOT part of totalHoldingCost (it allocates purchasePrice, already reflected in depreciation) */
  accumulatedAmortization: number;
  /** Cash holding cost = recurring + maintenance (amortization excluded to avoid double-counting the purchase price) */
  totalHoldingCost: number;
  /** True net expenditure = purchasePrice + totalHoldingCost - sellPrice (= depreciation + cash holding cost) */
  netExpenditure: number;
  /** Days of ownership */
  ownershipDays: number;
  /** Daily average cost = netExpenditure ÷ ownershipDays */
  dailyAverageCost: number;
}

/** 净资产计算结果 - net worth breakdown */
export interface NetWorthResult {
  /**
   * Total of all account balances (available + restricted + liabilities).
   *
   * @deprecated The value is unchanged for backwards compatibility, but the name
   * is misleading — it includes funds that are not freely spendable (公积金) and
   * negative liability balances. Prefer {@link NetWorthResult.availableLiquid} /
   * {@link NetWorthResult.restrictedLiquid} / {@link NetWorthResult.liabilities}.
   */
  liquidAssets: number;
  /** 可自由支配的账户余额合计 (excludes restricted and liability accounts) */
  availableLiquid: number;
  /** 计入净资产但不可自由支配的账户余额合计 (公积金 等 RESTRICTED_ACCOUNT_TYPES) */
  restrictedLiquid: number;
  /** 负债账户余额合计 (信用卡、贷款；通常为负数) */
  liabilities: number;
  /** Total asset valuations (sum of all active assets' current valuations) */
  assetValuations: number;
  /** Total unamortized purchase cost (internal use only, not shown to users) */
  unamortizedCost: number;
  /** Net worth = availableLiquid + restrictedLiquid + liabilities + assetValuations */
  netWorth: number;
}

/** 净资产趋势数据点 - a single data point in the net worth trend chart */
export interface NetWorthTrendPoint {
  date: string; // ISO 8601 date
  liquidAssets: number;
  assetValuations: number;
  netWorth: number;
}

/**
 * 指定日期的可用资金 - how much the user can actually spend on a given date.
 *
 * total = availableLiquid + maturedDeposits + netCashFlow
 *
 * 受限账户（公积金）永不计入，无论目标日期多远；负债账户不计入。
 * 定期存款只算本金，不含任何利息。
 */
export interface UsableAssetsResult {
  /** The queried date (YYYY-MM-DD) */
  targetDate: string;
  /** 可自由支配的活期余额 (no maturity date, not restricted, not a liability) */
  availableLiquid: number;
  /** 目标日期前已到期的定期存款本金合计 (maturityDate <= targetDate) */
  maturedDeposits: number;
  /** 当前月的下一月至目标月累计的净现金流 */
  netCashFlow: number;
  /** availableLiquid + maturedDeposits + netCashFlow */
  total: number;
  /** Number of months counted in netCashFlow (0 when targetDate is in the current month) */
  monthsCounted: number;
}

/** 次均成本计算结果 */
export interface UsageResult {
  /** Number of usage records in the app */
  useCount: number;
  /** Initial use count set by user (from asset.initialUseCount) */
  initialUseCount: number;
  /** Total uses = initialUseCount + useCount */
  totalUseCount: number;
  /** costPerUse = purchasePrice / totalUseCount (Infinity if totalUseCount=0) */
  costPerUse: number;
  /** Date of last use, null if never used */
  lastUsedAt: string | null;
  /** Days since last use (or days since purchase if never used) */
  daysSinceLastUse: number;
  /** True if unused for 90+ days (or never used and owned 90+ days) */
  isNeglected: boolean;
  /** Usage count in last 30 days */
  recentUseCount: number;
}

/** 闲置提醒条目 */
export interface UsageNeglect {
  assetId: string;
  assetName: string;
  category: string;
  daysSinceLastUse: number;
  costPerUse: number;
}

// ──────────────────────────────────────────────
// REQ-3 折旧预测与出售窗口 (Depreciation Forecast)
// ──────────────────────────────────────────────

/**
 * 折旧预测所用的价值模型。决定「未来价值曲线怎么画」。
 */
export type DepreciationValueModel =
  /** 自定义年折旧率：指数衰减 `anchor × (1 − rate)^(m/12)`（REQ-3.2） */
  | 'custom-rate'
  /** 预期寿命分摊：从锚点线性衰减到 0 */
  | 'linear-to-zero'
  /** 残值分摊：从锚点线性衰减到残值，之后保持残值 */
  | 'linear-to-residual'
  /** 不分摊：价值保持锚点不变 */
  | 'flat'
  /** 无可用曲线（simple_linear 且未设置自定义折旧率）：只能预测成本，不能预测价值 */
  | 'unavailable';

/** 折旧预测曲线上的一个点（按月推进，0 = 本月） */
export interface DepreciationForecastPoint {
  /** 距当前的月偏移（0 = 当前月） */
  monthOffset: number;
  /** 该点对应的月份（YYYY-MM） */
  month: string;
  /** 按价值模型预测的资产价值；模型不可用时为 null */
  projectedValue: number | null;
  /** 自购入以来的累计持有成本（累计已发生 + 按当前月度成本外推） */
  cumulativeCost: number;
  /** 从今天起继续持有到该月的「前瞻净值」= 届时价值 − 期间的持有成本（不含历史沉没成本） */
  forwardNet: number;
}

/** 折旧预测整体结果（REQ-3.1） */
export interface DepreciationForecast {
  /** 曲线所使用的价值模型 */
  model: DepreciationValueModel;
  /** 锚点价值（手动估值优先，缺省用策略推算的当前价值） */
  anchorValue: number;
  /** 策略推算的当前价值（未做手动修正时的锚点） */
  strategyValue: number;
  /** 预测月数（默认 24） */
  horizonMonths: number;
  /** 逐月预测点（含 offset 0） */
  points: DepreciationForecastPoint[];
  /** 出售窗口建议（基于曲线与成本外推） */
  sellWindow: SellWindowAdvice;
}

/** 出售窗口建议（REQ-3.1 的核心输出） */
export interface SellWindowAdvice {
  /**
   * - sell-by：价值持续下跌，应尽快在窗口内出售（解决「卖得太晚」）
   * - no-pressure：按当前设置价值不下降，没有必须出售的时间点
   * - unavailable：价值模型不可用（成本预测仍可用）
   */
  kind: 'sell-by' | 'no-pressure' | 'unavailable';
  /** 价值跌破「悬崖线」（锚点值 × 30% 与残值取高者）的月偏移；null = 预测期内不会跌破 */
  cliffMonth: number | null;
  /** 累计持有成本首次超过届时剩余价值的月偏移（「越持越亏」拐点）；null = 预测期内不会 */
  costOverValueMonth: number | null;
  /** 建议出售窗口起点（月偏移）；不可用时为 null */
  windowStart: number | null;
  /** 建议出售窗口终点（月偏移，含）；不可用时为 null */
  windowEnd: number | null;
}

// ──────────────────────────────────────────────
// App Settings Types
// ──────────────────────────────────────────────

/** 应用配置 - structured representation of app settings */
export interface AppSettings {
  /** Whether app lock (PIN + biometric) is enabled */
  appLockEnabled: boolean;
  /** PIN hash (stored securely via expo-secure-store) */
  pinHash: string | null;
  /** Whether biometric authentication is enabled */
  biometricEnabled: boolean;
  /** Theme color key */
  themeColor: string;
  /** 'system' | 'light' | 'dark' */
  darkMode: 'system' | 'light' | 'dark';
  /** 基准货币（ISO 4217 代码）。所有账户余额、资产估值汇总到该货币。 */
  baseCurrency: string;
  /** Net worth target amount */
  netWorthGoal: number | null;
}

/** Default app settings */
export const DEFAULT_SETTINGS: AppSettings = {
  appLockEnabled: false,
  pinHash: null,
  biometricEnabled: false,
  themeColor: '#6C5CE7',
  darkMode: 'system',
  baseCurrency: 'CNY',
  netWorthGoal: null,
};
