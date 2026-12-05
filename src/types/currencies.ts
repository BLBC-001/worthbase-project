/**
 * WorthBase (家底) - Currency Catalog
 * 货币代码（ISO 4217）→ 显示符号 / 中文名 的映射。
 *
 * F1 多币种的唯一数据源：账户和设置只存「代码」，符号一律由这里派生，
 * 不做「符号 + 代码」双字段并存 —— 避免两处对不上。
 */

export interface CurrencyInfo {
  /** ISO 4217 代码（存库、联网用的标识） */
  code: string;
  /** 显示符号（纯展示，派生值，不存库） */
  symbol: string;
  /** 中文名 */
  nameZh: string;
}

/** 支持的货币目录。基准货币与账户货币都从这张表里选。 */
export const CURRENCIES: Record<string, CurrencyInfo> = {
  CNY: { code: 'CNY', symbol: '¥', nameZh: '人民币' },
  HKD: { code: 'HKD', symbol: 'HK$', nameZh: '港币' },
  MOP: { code: 'MOP', symbol: 'MOP$', nameZh: '澳门元' },
  USD: { code: 'USD', symbol: '$', nameZh: '美元' },
  EUR: { code: 'EUR', symbol: '€', nameZh: '欧元' },
  GBP: { code: 'GBP', symbol: '£', nameZh: '英镑' },
  JPY: { code: 'JPY', symbol: 'JP¥', nameZh: '日元' },
  KRW: { code: 'KRW', symbol: '₩', nameZh: '韩元' },
};

/** 默认基准货币。存量账户与旧符号（¥）都回落到人民币。 */
export const DEFAULT_BASE_CURRENCY = 'CNY';

/** 货币选择器里展示的顺序。 */
export const CURRENCY_ORDER: string[] = ['CNY', 'HKD', 'MOP', 'USD', 'EUR', 'GBP', 'JPY', 'KRW'];

export function isSupportedCurrency(code: string): boolean {
  return code in CURRENCIES;
}

/** 非法的代码回落为 null，由调用方决定是否用默认值。 */
export function normalizeCurrencyCode(value: string | null | undefined): string | null {
  if (value && isSupportedCurrency(value)) return value;
  return null;
}

/** 代码 → 显示符号；未知代码原样返回（宁可显示代码也不猜符号）。 */
export function currencySymbolFor(code: string | null | undefined): string {
  if (!code) return CURRENCIES[DEFAULT_BASE_CURRENCY].symbol;
  return CURRENCIES[code]?.symbol ?? code;
}

/** 代码 → 中文名。 */
export function currencyNameZh(code: string | null | undefined): string {
  if (!code) return CURRENCIES[DEFAULT_BASE_CURRENCY].nameZh;
  return CURRENCIES[code]?.nameZh ?? code;
}

/**
 * 旧版设置的 `currency_symbol`（手选符号）→ ISO 代码。
 * 仅用于一次性迁移存量设置；`$` 的歧义按 USD 处理（用户此后可在设置里改）。
 */
export function isoCodeFromLegacySymbol(symbol: string | null | undefined): string {
  switch (symbol) {
    case '¥': return 'CNY';
    case '$': return 'USD';
    case '€': return 'EUR';
    case '£': return 'GBP';
    case '₩': return 'KRW';
    default: return DEFAULT_BASE_CURRENCY;
  }
}
