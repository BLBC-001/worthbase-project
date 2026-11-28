/**
 * WorthBase (家底) - Exchange Rate Service
 * 通用「任意货币对」汇率服务（F1 多币种）。
 *
 * 复用 metal-price-service 的四层 fallback 思路，但把固定的 USD→CNY 参数化成
 * `from → to` 任意货币对；按「货币对 + 日期」落库，供净资产趋势按快照日换算。
 *
 * 汇率解析顺序：
 *   1. 同币种 → 恒等（不联网、不落库）
 *   2. 库里该日期的精确汇率（含手动补录）
 *   3. 联网：换到 CNY 时优先腾讯/新浪（国内快）；否则 er-api / frankfurter；
 *      历史日期只走 frankfurter（免费历史汇率）
 *   4. 库里 <= 该日期最近一条（当天近似兜底）
 *   5. 全部失败 → 1（恒等，UI 不阻塞，由调用方标注 stale）
 *
 * 隐私（SEC-1.1）：请求只携带货币对代码，不含任何账户/余额信息。
 * 性能（PERF-1.5）：整条汇率链总预算 7 秒。
 */

import { ExchangeRateRepository } from '@/db/exchange-rate-repository';
import { DEFAULT_BASE_CURRENCY } from '@/types/currencies';
import { getCurrentDate } from '@/utils/format';
import type { Account } from '@/types/models';

/** 整条汇率链的总预算（PERF-1.5：7 秒内必须给出结果） */
const FX_CHAIN_BUDGET_MS = 7000;
/** 单个汇率源超时（国内源正常 <0.2s，6s 已很宽松） */
const FETCH_TIMEOUT_MS = 6000;
/** 汇率合理性上界：挡住解析错位导致的离谱数值（各货币对量级差异大，只挡非正/超大） */
const RATE_MAX = 100000;

export interface ResolvedRate {
  /** from → to 的汇率（拿不到时恒等 1） */
  rate: number;
  /** true = 取自本地缓存/近似，非本次联网 */
  fromCache: boolean;
  /** 来源标识（诊断用） */
  source: string;
}

interface FxSource {
  name: string;
  url: string;
  headers?: Record<string, string>;
  parse: (res: Response) => Promise<number | null>;
}

function isPlausible(rate: unknown): rate is number {
  return typeof rate === 'number' && isFinite(rate) && rate > 0 && rate < RATE_MAX;
}

/** JSON 型：{ rates: { [to]: number } }（er-api / frankfurter 同形） */
function parseJsonRate(body: string, to: string): number | null {
  try {
    const json = JSON.parse(body);
    const rate = json?.rates?.[to];
    return isPlausible(rate) ? rate : null;
  } catch {
    return null;
  }
}

/**
 * 分隔符型：从 `v_xxx="a~b~6.7050~..."` 或 `var hq_str="t,6.7050,..."` 中取汇率。
 * 接口是 GBK 编码，但数字与分隔符是 ASCII，只按分隔符取候选片段并做数值校验。
 */
function parseDelimitedRate(body: string, delimiter: '~' | ','): number | null {
  const quoted = body.match(/"([^"]*)"/);
  const fields = (quoted ? quoted[1] : body).split(delimiter);
  for (const field of fields.slice(0, 8)) {
    const n = parseFloat(String(field).trim());
    if (isPlausible(n) && /^[\d.]+$/.test(String(field).trim())) return n;
  }
  return null;
}

/** 当前汇率源链：换到 CNY 时国内源优先，其余走通用源 */
function latestSources(from: string, to: string): FxSource[] {
  const sources: FxSource[] = [];
  if (to === 'CNY') {
    sources.push({
      name: 'tencent',
      url: `https://qt.gtimg.cn/q=wh${from}CNY`,
      parse: async res => parseDelimitedRate(await res.text(), '~'),
    });
    sources.push({
      name: 'sina',
      url: `https://hq.sinajs.cn/list=fx_s${from.toLowerCase()}cny`,
      headers: { Referer: 'https://finance.sina.com.cn' },
      parse: async res => parseDelimitedRate(await res.text(), ','),
    });
  }
  sources.push({
    name: 'er-api',
    url: `https://open.er-api.com/v6/latest/${from}`,
    parse: async res => parseJsonRate(await res.text(), to),
  });
  sources.push({
    name: 'frankfurter',
    url: `https://api.frankfurter.dev/v1/latest?base=${from}&symbols=${to}`,
    parse: async res => parseJsonRate(await res.text(), to),
  });
  return sources;
}

/** 历史汇率源：免费历史汇率只有 frankfurter 稳定支持 */
function historicalSource(from: string, to: string, date: string): FxSource {
  return {
    name: 'frankfurter-historical',
    url: `https://api.frankfurter.dev/v1/${date}?base=${from}&symbols=${to}`,
    parse: async res => parseJsonRate(await res.text(), to),
  };
}

/** 带超时的 fetch */
async function fetchWithTimeout(url: string, timeoutMs: number, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** 依次尝试源链，返回第一个可用汇率；全挂返回 null */
async function fetchRateFromSources(sources: FxSource[]): Promise<{ rate: number; source: string } | null> {
  const startedAt = Date.now();
  for (const source of sources) {
    const remaining = FX_CHAIN_BUDGET_MS - (Date.now() - startedAt);
    if (remaining <= 500) {
      console.warn('[ExchangeRate] 汇率链超出总预算，停止尝试后续源');
      break;
    }
    try {
      const res = await fetchWithTimeout(source.url, Math.min(FETCH_TIMEOUT_MS, remaining), {
        headers: source.headers,
      });
      if (!res.ok) throw new Error(`fx api http error: ${res.status}`);
      const rate = await source.parse(res);
      if (rate === null) throw new Error('fx rate missing or out of plausible range');
      return { rate, source: source.name };
    } catch (err) {
      console.warn(`[ExchangeRate] 汇率源失败，尝试下一个: ${source.name}`, err);
    }
  }
  return null;
}

/** 在升序汇率序列里找 <= date 的最近一条（线性扫描，数据量小） */
function nearestRateFor(
  rates: { asOfDate: string; rate: number }[],
  date: string
): number | null {
  let result: number | null = null;
  for (const r of rates) {
    if (r.asOfDate <= date) result = r.rate;
    else break;
  }
  return result;
}

export const ExchangeRateService = {
  /**
   * 取 from → to 在某日期的汇率。
   * 依次走：同币种恒等 → 库里精确 → 联网 → 库里最近近似 → 恒等兜底。
   */
  async getRate(from: string, to: string, asOfDate?: string): Promise<ResolvedRate> {
    if (from === to) return { rate: 1, fromCache: true, source: 'identity' };

    const date = asOfDate ?? getCurrentDate();
    const today = getCurrentDate();

    // 1. 库里精确（含手动补录）
    const stored = await ExchangeRateRepository.getRate(from, to, date);
    if (stored !== null) return { rate: stored, fromCache: true, source: 'db' };

    // 2. 联网（历史日期只走 frankfurter）
    const isPast = date < today;
    const fetched = isPast
      ? await fetchRateFromSources([historicalSource(from, to, date)])
      : await fetchRateFromSources(latestSources(from, to));
    if (fetched) {
      await ExchangeRateRepository.upsertRate(from, to, date, fetched.rate, fetched.source);
      return { rate: fetched.rate, fromCache: false, source: fetched.source };
    }

    // 3. 库里最近近似（当天近似兜底）
    const nearest = await ExchangeRateRepository.getNearestRate(from, to, date);
    if (nearest) return { rate: nearest.rate, fromCache: true, source: `nearest(${nearest.asOfDate})` };

    // 4. 恒等兜底
    return { rate: 1, fromCache: true, source: 'fallback' };
  },

  /**
   * 把「账户 → 余额」折算到基准货币，返回 accountId → 汇率。
   * 全为基准货币时直接恒等，不触发任何联网。
   */
  async getRatesByAccount(
    accounts: Account[],
    baseCurrency: string = DEFAULT_BASE_CURRENCY,
    asOfDate?: string
  ): Promise<Map<string, number>> {
    const base = baseCurrency || DEFAULT_BASE_CURRENCY;
    const foreignCurrencies = new Set<string>();
    for (const a of accounts) {
      const c = a.currencyCode || DEFAULT_BASE_CURRENCY;
      if (c !== base) foreignCurrencies.add(c);
    }

    if (foreignCurrencies.size === 0) {
      return new Map(accounts.map(a => [a.id, 1]));
    }

    const rateByCurrency = new Map<string, number>();
    for (const c of foreignCurrencies) {
      const { rate } = await this.getRate(c, base, asOfDate);
      rateByCurrency.set(c, rate);
    }

    const result = new Map<string, number>();
    for (const a of accounts) {
      const c = a.currencyCode || DEFAULT_BASE_CURRENCY;
      result.set(a.id, c === base ? 1 : (rateByCurrency.get(c) ?? 1));
    }
    return result;
  },

  /**
   * 历史趋势用：为每个快照日期算好 accountId → 汇率。
   * 先联网确保「今天」的汇率落库（每货币一次），历史日期用库里最近近似。
   * 返回 date → (accountId → rate)。
   */
  async getRatesByAccountForDates(
    accounts: Account[],
    baseCurrency: string = DEFAULT_BASE_CURRENCY,
    dates: string[]
  ): Promise<Map<string, Map<string, number>>> {
    const base = baseCurrency || DEFAULT_BASE_CURRENCY;
    const foreignCurrencies = new Set<string>();
    for (const a of accounts) {
      const c = a.currencyCode || DEFAULT_BASE_CURRENCY;
      if (c !== base) foreignCurrencies.add(c);
    }

    const result = new Map<string, Map<string, number>>();

    if (foreignCurrencies.size === 0) {
      const identityByAccount = new Map(accounts.map(a => [a.id, 1]));
      for (const d of dates) result.set(d, identityByAccount);
      return result;
    }

    // 确保今天汇率落库（历史日期再近似时至少能回落到今天）
    for (const c of foreignCurrencies) {
      await this.getRate(c, base);
    }

    // 每个外币一次性拉全量汇率，JS 内做 <= date 最近近似，避免每日期一次查询
    const ratesByCurrency = new Map<string, { asOfDate: string; rate: number }[]>();
    for (const c of foreignCurrencies) {
      ratesByCurrency.set(c, await ExchangeRateRepository.getRatesForPair(c, base));
    }

    for (const d of dates) {
      const byAccount = new Map<string, number>();
      for (const a of accounts) {
        const c = a.currencyCode || DEFAULT_BASE_CURRENCY;
        const rate = c === base
          ? 1
          : (nearestRateFor(ratesByCurrency.get(c) ?? [], d) ?? 1);
        byAccount.set(a.id, rate);
      }
      result.set(d, byAccount);
    }
    return result;
  },
};
