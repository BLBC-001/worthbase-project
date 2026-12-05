/// <reference types="jest" />

/**
 * 占比页：点分类看明细
 */

import React from 'react';
import { act, create, ReactTestRenderer } from 'react-test-renderer';
import AllocationScreen from '../app/allocation';
import { AssetRepository } from '@/db/asset-repository';
import { ValuationRepository } from '@/db/valuation-repository';
import { HoldingCostCalculator } from '@/engine/HoldingCostCalculator';
import { AssetCategory, AssetStatus } from '@/types/enums';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
    useFocusEffect: (cb: () => void) => {
      useEffect(cb, [cb]);
    },
  };
});

jest.mock('@/db/asset-repository', () => ({ AssetRepository: { getAll: jest.fn(async () => []) } }));

jest.mock('@/db/valuation-repository', () => ({
  ValuationRepository: { getLatestForAllAssets: jest.fn(async () => new Map()) },
}));

jest.mock('@/engine/HoldingCostCalculator', () => ({
  HoldingCostCalculator: { calculateAll: jest.fn(async () => new Map()) },
}));

jest.mock('@/stores/settings-store', () => ({
  useSettingsStore: () => ({ currencySymbol: '¥' }),
}));

const getAll = AssetRepository.getAll as jest.Mock;
const getLatest = ValuationRepository.getLatestForAllAssets as jest.Mock;
const calculateAll = HoldingCostCalculator.calculateAll as jest.Mock;

function asset(id: string, name: string, category: AssetCategory) {
  return {
    id,
    name,
    category,
    status: AssetStatus.ACTIVE,
    valuationTracking: true,
    purchasePrice: 0,
    currentValuation: null,
  };
}

const assets = [
  asset('a1', '本田雅阁', AssetCategory.VEHICLE),
  asset('a2', '小牛电动车', AssetCategory.VEHICLE),
  asset('a3', '索尼相机', AssetCategory.ELECTRONICS),
  // 没登记估值的老物件：不进图，但月成本是真花出去的
  { ...asset('a4', '旧手机', AssetCategory.ELECTRONICS), valuationTracking: false },
];

const valuations = new Map([
  ['a1', 200000],
  ['a2', 50000],
  ['a3', 5000],
]);

const costs = new Map([
  ['a1', 1200],
  ['a2', 100],
  ['a3', 30],
  ['a4', 200],
]);

async function renderScreen(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(React.createElement(AllocationScreen));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return tree;
}

function pressRow(tree: ReactTestRenderer, category: string) {
  const nodes = tree.root.findAll(
    (node) => node.props?.testID === `alloc-row-${category}` && typeof node.props.onPress === 'function'
  );
  expect(nodes.length).toBeGreaterThan(0);
  act(() => {
    nodes[0].props.onPress();
  });
}

describe('占比页的分类明细', () => {
  beforeEach(() => {
    getAll.mockResolvedValue(assets);
    getLatest.mockResolvedValue(valuations);
    calculateAll.mockResolvedValue(costs);
  });

  test('没点之前不显示任何资产名', async () => {
    const tree = await renderScreen();
    const json = JSON.stringify(tree.toJSON());
    expect(json).not.toContain('本田雅阁');
    expect(json).not.toContain('索尼相机');
  });

  test('点「车辆」只列出车辆这一类', async () => {
    const tree = await renderScreen();
    pressRow(tree, AssetCategory.VEHICLE);

    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('本田雅阁');
    expect(json).toContain('小牛电动车');
    expect(json).not.toContain('索尼相机');
  });

  test('明细里带每项的估值和月成本，合计对得上', async () => {
    const tree = await renderScreen();
    pressRow(tree, AssetCategory.VEHICLE);

    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('200,000.00');
    expect(json).toContain('50,000.00');
    expect(json).toContain('1,200.00');
    // 20 万 + 5 万
    expect(json).toContain('250,000.00');
  });

  test('点「电子产品」只看得到相机', async () => {
    const tree = await renderScreen();
    pressRow(tree, AssetCategory.ELECTRONICS);

    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('索尼相机');
    expect(json).not.toContain('本田雅阁');
  });

  test('切到成本视图，总额把没估值的也算进去', async () => {
    const tree = await renderScreen();
    const buttons = tree.root.findAll(
      (node) => node.props?.testID === 'mode-cost' && typeof node.props.onPress === 'function'
    );
    act(() => {
      buttons[0].props.onPress();
    });

    const json = JSON.stringify(tree.toJSON());
    // 图里是 1330（1200+100+30），加上旧手机 200 就是 1530
    expect(json).toContain('1,530.00');
    expect(json).toContain('来自未估值资产');
  });

  test('没估值的资产不会混进分类明细', async () => {
    const tree = await renderScreen();
    pressRow(tree, AssetCategory.ELECTRONICS);

    const json = JSON.stringify(tree.toJSON());
    expect(json).toContain('索尼相机');
    expect(json).not.toContain('旧手机');
  });
});
