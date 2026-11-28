/// <reference types="jest" />

/**
 * WorthBase (家底) - Multi-currency (F1) unit tests
 * 覆盖三块：
 *  1. 货币目录的纯函数（currencies.ts）
 *  2. 汇率服务 fallback 链（exchange-rate-service.ts，mock 仓储与 fetch）
 *  3. 净资产引擎的换算（NetWorthCalculator.sumByBucket / buildTrendSeries）
 */

import {
  DEFAULT_BASE_CURRENCY,
  isSupportedCurrency,
  normalizeCurrencyCode,
  currencySymbolFor,
  currencyNameZh,
  isoCodeFromLegacySymbol,
} from '@/types/currencies';
import { ExchangeRateService } from '@/services/exchange-rate-service';
import { ExchangeRateRepository } from '@/db/exchange-rate-repository';
import { NetWorthCalculator } from '@/engine/NetWorthCalculator';
import { AccountType } from '@/types/enums';
import type { Account } from '@/types/models';

jest.mock('@/db/exchange-rate-repository', () => ({
  ExchangeRateRepository: {
    getRate: jest.fn(),
    getNearestRate: jest.fn(),
    getRatesForPair: jest.fn(),
    upsertRate: jest.fn(),
  },
}));

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: 'a1',
    name: '账户',
    type: AccountType.BANK_CARD,
    icon: null,
    sortOrder: 0,
    currencyCode: 'CNY',
    maturityDate: null,
    deletedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

// ─── 1. 货币目录 ───
describe('currency catalog', () => {
  test('isSupportedCurrency 只认目录内代码，大小写敏感', () => {
    expect(isSupportedCurrency('CNY')).toBe(true);
    expect(isSupportedCurrency('USD')).toBe(true);
    expect(isSupportedCurrency('cny')).toBe(false);
    expect(isSupportedCurrency('XXX')).toBe(false);
  });

  test('normalizeCurrencyCode 归一化非法值', () => {
    expect(normalizeCurrencyCode('HKD')).toBe('HKD');
    expect(normalizeCurrencyCode('XXX')).toBeNull();
    expect(normalizeCurrencyCode('cny')).toBeNull();
    expect(normalizeCurrencyCode(null)).toBeNull();
    expect(normalizeCurrencyCode(undefined)).toBeNull();
  });

  test('currencySymbolFor / currencyNameZh 默认回落', () => {
    expect(currencySymbolFor(undefined)).toBe('¥');
    expect(currencySymbolFor('USD')).toBe('$');
    expect(currencySymbolFor('XXX')).toBe('XXX');
    expect(currencyNameZh('CNY')).toBe('人民币');
    expect(currencyNameZh('USD')).toBe('美元');
  });

  test('isoCodeFromLegacySymbol 旧符号一次性映射到 ISO 代码', () => {
    expect(isoCodeFromLegacySymbol('¥')).toBe('CNY');
    expect(isoCodeFromLegacySymbol('$')).toBe('USD');
    expect(isoCodeFromLegacySymbol('€')).toBe('EUR');
    expect(isoCodeFromLegacySymbol('£')).toBe('GBP');
    expect(isoCodeFromLegacySymbol('₩')).toBe('KRW');
    expect(isoCodeFromLegacySymbol(null)).toBe(DEFAULT_BASE_CURRENCY);
  });
});

// ─── 2. 汇率服务 fallback 链 ───
describe('ExchangeRateService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (globalThis as any).fetch = jest.fn();
  });

  test('getRate: 同币种恒等，不查库不联网', async () => {
    const r = await ExchangeRateService.getRate('CNY', 'CNY');
    expect(r).toEqual({ rate: 1, fromCache: true, source: 'identity' });
    expect(ExchangeRateRepository.getRate).not.toHaveBeenCalled();
    expect((globalThis as any).fetch).not.toHaveBeenCalled();
  });

  test('getRate: 库里精确命中优先于联网', async () => {
    (ExchangeRateRepository.getRate as jest.Mock).mockResolvedValue(7.2);
    const r = await ExchangeRateService.getRate('USD', 'CNY', '2026-01-15');
    expect(r).toEqual({ rate: 7.2, fromCache: true, source: 'db' });
    expect((globalThis as any).fetch).not.toHaveBeenCalled();
    expect(ExchangeRateRepository.upsertRate).not.toHaveBeenCalled();
  });

  test('getRate: 联网失败回落到库里最近近似', async () => {
    (ExchangeRateRepository.getRate as jest.Mock).mockResolvedValue(null);
    (ExchangeRateRepository.getNearestRate as jest.Mock).mockResolvedValue({
      rate: 6.5,
      asOfDate: '2026-01-10',
    });
    (globalThis as any).fetch = jest.fn(async () => { throw new Error('network down'); });

    const r = await ExchangeRateService.getRate('USD', 'CNY', '2026-01-15');
    expect(r).toEqual({ rate: 6.5, fromCache: true, source: 'nearest(2026-01-10)' });
  });

  test('getRate: 全部失败回落恒等 1', async () => {
    (ExchangeRateRepository.getRate as jest.Mock).mockResolvedValue(null);
    (ExchangeRateRepository.getNearestRate as jest.Mock).mockResolvedValue(null);
    (globalThis as any).fetch = jest.fn(async () => { throw new Error('network down'); });

    const r = await ExchangeRateService.getRate('USD', 'CNY', '2026-01-15');
    expect(r).toEqual({ rate: 1, fromCache: true, source: 'fallback' });
  });

  test('getRatesByAccount: 全基准货币恒等，不联网', async () => {
    const accounts = [
      makeAccount({ id: 'a1', currencyCode: 'CNY' }),
      makeAccount({ id: 'a2', currencyCode: 'CNY' }),
    ];
    const rates = await ExchangeRateService.getRatesByAccount(accounts, 'CNY');
    expect(rates).toEqual(new Map([['a1', 1], ['a2', 1]]));
    expect(ExchangeRateRepository.getRate).not.toHaveBeenCalled();
  });

  test('getRatesByAccount: 外币按汇率换算，基准账户恒等 1', async () => {
    (ExchangeRateRepository.getRate as jest.Mock).mockResolvedValue(7.1);
    const accounts = [
      makeAccount({ id: 'usd', currencyCode: 'USD' }),
      makeAccount({ id: 'cny', currencyCode: 'CNY' }),
    ];
    const rates = await ExchangeRateService.getRatesByAccount(accounts, 'CNY');
    expect(rates.get('usd')).toBe(7.1);
    expect(rates.get('cny')).toBe(1);
  });

  test('getRatesByAccountForDates: 历史日期按 <= 日期最近近似，早于首条回落 1', async () => {
    (ExchangeRateRepository.getRate as jest.Mock).mockResolvedValue(7.0); // 确保今天汇率不抛错
    (ExchangeRateRepository.getRatesForPair as jest.Mock).mockResolvedValue([
      { asOfDate: '2026-01-05', rate: 7.0 },
      { asOfDate: '2026-02-05', rate: 7.5 },
    ]);
    const accounts = [makeAccount({ id: 'usd', currencyCode: 'USD' })];

    const result = await ExchangeRateService.getRatesByAccountForDates(accounts, 'CNY', [
      '2025-12-01', '2026-01-10', '2026-02-01', '2026-03-01',
    ]);

    expect(result.get('2025-12-01')!.get('usd')).toBe(1); // 早于首条汇率 → 恒等
    expect(result.get('2026-01-10')!.get('usd')).toBe(7.0);
    expect(result.get('2026-02-01')!.get('usd')).toBe(7.0);
    expect(result.get('2026-03-01')!.get('usd')).toBe(7.5);
  });

  test('getRatesByAccountForDates: 全基准货币恒等，不查库', async () => {
    const accounts = [makeAccount({ id: 'a1', currencyCode: 'CNY' })];
    const result = await ExchangeRateService.getRatesByAccountForDates(accounts, 'CNY', [
      '2026-01-01', '2026-01-02',
    ]);
    expect(result.get('2026-01-01')!.get('a1')).toBe(1);
    expect(result.get('2026-01-02')!.get('a1')).toBe(1);
    expect(ExchangeRateRepository.getRatesForPair).not.toHaveBeenCalled();
  });
});

// ─── 3. 净资产引擎换算 ───
describe('NetWorthCalculator multi-currency', () => {
  test('sumByBucket: 每个账户余额乘以其汇率后再分桶相加', () => {
    const accounts = [
      makeAccount({ id: 'usd', currencyCode: 'USD' }),
      makeAccount({ id: 'cny', currencyCode: 'CNY' }),
      makeAccount({ id: 'cc', type: AccountType.CREDIT_CARD, currencyCode: 'USD' }),
    ];
    const balances = new Map([['usd', 100], ['cny', 200], ['cc', -50]]);
    const rates = new Map([['usd', 7], ['cny', 1], ['cc', 7]]);

    const r = NetWorthCalculator.sumByBucket(
      accounts,
      balances,
      new Date('2026-11-08T00:00:00Z'),
      rates
    );

    expect(r.availableLiquid).toBe(900); // 100×7 + 200×1
    expect(r.restrictedLiquid).toBe(0);
    expect(r.liabilities).toBe(-350); // -50×7
    expect(r.liquidAssets).toBe(550); // 900 + 0 + (-350)
  });

  test('buildTrendSeries: 每个快照日用当日汇率换算净资产', () => {
    const series = NetWorthCalculator.buildTrendSeries({
      accounts: [makeAccount({ id: 'usd', currencyCode: 'USD' })],
      trackedAssets: [],
      valuationHistories: new Map(),
      dates: ['2026-01-01', '2026-01-02'],
      snapshots: [{ accountId: 'usd', balance: 100, snapshotDate: '2026-01-01' }],
      ratesByAccountByDate: new Map([
        ['2026-01-01', new Map([['usd', 7]])],
        ['2026-01-02', new Map([['usd', 7.5]])],
      ]),
    });

    expect(series.get('2026-01-01')?.netWorth).toBe(700);
    expect(series.get('2026-01-02')?.netWorth).toBe(750); // 结转余额 × 次日汇率
  });

  test('buildTrendSeries: 缺省汇率时按 1:1（与 F1 之前口径一致）', () => {
    const series = NetWorthCalculator.buildTrendSeries({
      accounts: [makeAccount({ id: 'usd', currencyCode: 'USD' })],
      trackedAssets: [],
      valuationHistories: new Map(),
      dates: ['2026-01-01'],
      snapshots: [{ accountId: 'usd', balance: 100, snapshotDate: '2026-01-01' }],
    });

    expect(series.get('2026-01-01')?.netWorth).toBe(100);
  });
});
