/**
 * WorthBase (家底) - Exchange Rate Repository
 * 历史汇率的读写。汇率按「货币对 + 日期」维度存储，供净资产趋势按快照日换算（REQ-1.3）。
 * 表里只存货币对代码与汇率，不含任何账户/余额数据（SEC-1.1）。
 */

import { getDatabase, generateId } from './client';

export interface ExchangeRate {
  id: string;
  /** 源货币（ISO 4217） */
  fromCurrency: string;
  /** 目标货币（ISO 4217） */
  toCurrency: string;
  /** from → to 的汇率 */
  rate: number;
  /** 汇率生效日期 (YYYY-MM-DD) */
  asOfDate: string;
  /** 来源标识（网络源名 / manual 等），诊断用 */
  source: string | null;
  createdAt: string;
}

export const ExchangeRateRepository = {
  /** 取某日期的精确汇率；无记录返回 null */
  async getRate(fromCurrency: string, toCurrency: string, asOfDate: string): Promise<number | null> {
    const db = getDatabase();
    const row = await db.getFirstAsync<{ rate: number }>(
      `SELECT rate FROM exchange_rates
       WHERE from_currency = ? AND to_currency = ? AND as_of_date = ?
       ORDER BY created_at DESC LIMIT 1;`,
      fromCurrency, toCurrency, asOfDate
    );
    return row?.rate ?? null;
  },

  /** 取某货币对的全部汇率，按日期升序（历史趋势批量换算用） */
  async getRatesForPair(
    fromCurrency: string,
    toCurrency: string
  ): Promise<{ asOfDate: string; rate: number }[]> {
    const db = getDatabase();
    const rows = await db.getAllAsync<{ as_of_date: string; rate: number }>(
      `SELECT as_of_date, rate FROM exchange_rates
       WHERE from_currency = ? AND to_currency = ?
       ORDER BY as_of_date ASC;`,
      fromCurrency, toCurrency
    );
    return rows.map(r => ({ asOfDate: r.as_of_date, rate: r.rate }));
  },

  /** 取 <= asOfDate 最近一条汇率（当天近似兜底用） */
  async getNearestRate(
    fromCurrency: string,
    toCurrency: string,
    asOfDate: string
  ): Promise<{ rate: number; asOfDate: string } | null> {
    const db = getDatabase();
    const row = await db.getFirstAsync<{ rate: number; as_of_date: string }>(
      `SELECT rate, as_of_date FROM exchange_rates
       WHERE from_currency = ? AND to_currency = ? AND as_of_date <= ?
       ORDER BY as_of_date DESC LIMIT 1;`,
      fromCurrency, toCurrency, asOfDate
    );
    return row ? { rate: row.rate, asOfDate: row.as_of_date } : null;
  },

  /** 按 (货币对 + 日期) upsert 一条汇率 */
  async upsertRate(
    fromCurrency: string,
    toCurrency: string,
    asOfDate: string,
    rate: number,
    source: string | null = null
  ): Promise<void> {
    const db = getDatabase();
    const now = new Date().toISOString();
    const existing = await db.getFirstAsync<{ id: string }>(
      `SELECT id FROM exchange_rates
       WHERE from_currency = ? AND to_currency = ? AND as_of_date = ?
       LIMIT 1;`,
      fromCurrency, toCurrency, asOfDate
    );
    if (existing) {
      await db.runAsync(
        'UPDATE exchange_rates SET rate = ?, source = ?, created_at = ? WHERE id = ?;',
        rate, source, now, existing.id
      );
    } else {
      await db.runAsync(
        `INSERT INTO exchange_rates (id, from_currency, to_currency, rate, as_of_date, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?);`,
        generateId(), fromCurrency, toCurrency, rate, asOfDate, source, now
      );
    }
  },
};
