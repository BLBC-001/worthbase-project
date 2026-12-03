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
});
