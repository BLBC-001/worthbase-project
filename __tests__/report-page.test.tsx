/// <reference types="jest" />

/**
 * 月报 / 年报页的渲染测试
 */

import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import ReportsScreen from '../app/reports';
import { AccountRepository } from '@/db/account-repository';
import { AssetRepository } from '@/db/asset-repository';
import { BalanceSnapshotRepository } from '@/db/balance-snapshot-repository';
import { ValuationRepository } from '@/db/valuation-repository';
import { HoldingCostCalculator } from '@/engine/HoldingCostCalculator';
import { AssetCategory, AssetStatus } from '@/types/enums';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    router: { push: jest.fn(), back: jest.fn() },
    // 真页面是在聚焦时跑一次，这里用 effect 模拟，别每次渲染都触发（不然会死循环）
    useFocusEffect: (cb: () => void) => {
      useEffect(cb, [cb]);
    },
  };
});

jest.mock('@/db/account-repository', () => ({ AccountRepository: { getAll: jest.fn(async () => []) } }));

jest.mock('@/db/asset-repository', () => ({ AssetRepository: { getByStatus: jest.fn(async () => []) } }));

jest.mock('@/db/balance-snapshot-repository', () => ({
  BalanceSnapshotRepository: {
    getAllSnapshotDates: jest.fn(async () => []),
    getAllSnapshotsChronological: jest.fn(async () => []),
  },
}));

jest.mock('@/db/valuation-repository', () => ({ ValuationRepository: { getByAsset: jest.fn(async () => []) } }));

jest.mock('@/engine/HoldingCostCalculator', () => ({
  HoldingCostCalculator: { calculateAll: jest.fn(async () => new Map()) },
}));

jest.mock('@/stores/settings-store', () => ({
  useSettingsStore: () => ({ currencySymbol: '¥' }),
}));

jest.mock('@/hooks/useToast', () => ({
  useToast: () => ({ show: jest.fn(), hide: jest.fn(), state: {} }),
}));

jest.mock('@/services/report-export-service', () => ({
  exportReport: jest.fn(async () => '/docs/report.csv'),
}));

const getAll = AccountRepository.getAll as jest.Mock;
const getByStatus = AssetRepository.getByStatus as jest.Mock;
const getDates = BalanceSnapshotRepository.getAllSnapshotDates as jest.Mock;
const getSnapshots = BalanceSnapshotRepository.getAllSnapshotsChronological as jest.Mock;
const getByAsset = ValuationRepository.getByAsset as jest.Mock;
const calculateAll = HoldingCostCalculator.calculateAll as jest.Mock;

async function renderScreen(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(React.createElement(ReportsScreen));
  });
  // 数据是逐层 await 拉出来的，多给一轮宏任务让它跑完
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return tree;
}

function today(): string {
  return new Date().toISOString().substring(0, 10);
}

describe('月报 / 年报页', () => {
  beforeEach(() => {
    getAll.mockResolvedValue([]);
    getByStatus.mockResolvedValue([]);
    getDates.mockResolvedValue([]);
    getSnapshots.mockResolvedValue([]);
    getByAsset.mockResolvedValue([]);
    calculateAll.mockResolvedValue(new Map());
  });

  test('一条快照都没有时提示没数据，不给编数字', async () => {
    const tree = await renderScreen();
    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('没有快照');
    // 没数据就别摆出「期初 / 持有成本」这些数字栏
    expect(json).not.toContain('持有成本');
  });

  test('有快照时算出期末净值', async () => {
    getAll.mockResolvedValue([{ id: 'acc1' }]);
    getByStatus.mockResolvedValue([
      {
        id: 'a1',
        name: '相机',
        category: AssetCategory.ELECTRONICS,
        status: AssetStatus.ACTIVE,
        valuationTracking: true,
        purchasePrice: 8000,
        currentValuation: null,
      },
    ]);
    getDates.mockResolvedValue([today()]);
    getSnapshots.mockResolvedValue([{ accountId: 'acc1', balance: 10000, snapshotDate: today() }]);

    const tree = await renderScreen();
    const json = JSON.stringify(tree.toJSON());
    // 余额 10000 + 资产没估值时回落购入价 8000
    expect(json).toContain('18,000.00');
    expect(json).toContain('净资产');
  });

  test('没估值的资产，持有成本照样算进报告', async () => {
    getAll.mockResolvedValue([{ id: 'acc1' }]);
    getByStatus.mockResolvedValue([
      {
        id: 'a1',
        name: '旧手机',
        category: AssetCategory.ELECTRONICS,
        status: AssetStatus.ACTIVE,
        valuationTracking: false, // 不进占比图
        purchasePrice: 3000,
        currentValuation: null,
      },
    ]);
    getDates.mockResolvedValue([today()]);
    getSnapshots.mockResolvedValue([{ accountId: 'acc1', balance: 10000, snapshotDate: today() }]);
    calculateAll.mockResolvedValue(new Map([['a1', { monthlyTotal: 250 }]]));

    const tree = await renderScreen();
    const json = JSON.stringify(tree.toJSON());
    // 图里没有它，但每月这 250 是真花出去的，报告得算
    expect(json).toContain('持有成本');
    expect(json).toContain('¥250.00');
  });

  test('翻到上一期不重新读数据库，只重算', async () => {
    getAll.mockResolvedValue([{ id: 'acc1' }]);
    getByStatus.mockResolvedValue([]);
    getDates.mockResolvedValue([today()]);
    getSnapshots.mockResolvedValue([{ accountId: 'acc1', balance: 10000, snapshotDate: today() }]);
    getByStatus.mockClear();

    const tree = await renderScreen();
    expect(getByStatus).toHaveBeenCalledTimes(1);

    const arrows = tree.root.findAll(
      (node) => node.props?.testID === 'period-prev' && typeof node.props.onPress === 'function'
    );
    act(() => {
      arrows[0].props.onPress();
    });

    expect(getByStatus).toHaveBeenCalledTimes(1);
  });
});
