/// <reference types="jest" />

/**
 * 报告导出的测试
 */

import { AssetCategory } from '@/types/enums';
import type { PeriodReport } from '@/engine/ReportBuilder';
import { buildReportCsv, buildReportHtml, exportReport, reportFileName } from '@/services/report-export-service';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';

jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: '/docs/',
  EncodingType: { UTF8: 'utf8' },
  writeAsStringAsync: jest.fn(async () => undefined),
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));

function makeReport(overrides: Partial<PeriodReport> = {}): PeriodReport {
  return {
    periodLabel: '2026年12月',
    startDate: '2026-12-01',
    endDate: '2026-12-31',
    monthCount: 1,
    openingNetWorth: 100000,
    closingNetWorth: 112000,
    change: 12000,
    changeRate: 12,
    holdingCostTotal: 800,
    allocation: [
      {
        category: AssetCategory.VEHICLE,
        value: 200000,
        valueShare: 80,
        monthlyCost: 1200,
        costShare: 60,
      },
    ],
    movers: [{ assetId: 'a1', name: '显卡', from: 5000, to: 3000, delta: -2000 }],
    trend: [{ month: '2026-12', netWorth: 112000, hasData: true }],
    monthsWithoutData: [],
    hasData: true,
    ...overrides,
  };
}

describe('报告导出 CSV', () => {
  test('开头带 BOM，Excel 打开中文不乱码', () => {
    const csv = buildReportCsv(makeReport());
    expect(csv.charCodeAt(0)).toBe(0xfeff);
  });

  test('摘要、逐月、占比、变动几块都在', () => {
    const csv = buildReportCsv(makeReport());
    expect(csv).toContain('期末净资产');
    expect(csv).toContain('112000.00');
    expect(csv).toContain('逐月净值');
    expect(csv).toContain('期末分类占比');
    expect(csv).toContain('最大变动');
  });

  test('分类名走中文标签，占比一位小数', () => {
    const csv = buildReportCsv(makeReport());
    expect(csv).toContain('车辆');
    expect(csv).toContain('80.0');
  });

  test('缺快照的月份写无数据，期初为空时也不编数字', () => {
    const csv = buildReportCsv(
      makeReport({
        openingNetWorth: null,
        change: null,
        changeRate: null,
        trend: [
          { month: '2026-11', netWorth: null, hasData: false },
          { month: '2026-12', netWorth: 112000, hasData: true },
        ],
        monthsWithoutData: ['2026-11'],
        periodLabel: '2026年',
        monthCount: 12,
      })
    );
    expect(csv).toContain('无数据');
    expect(csv).toContain('2026-11 没有快照，未做插值');
    expect(csv).toContain('"期初净资产",""');
  });

  test('名字里有逗号和引号时按 CSV 规矩转义', () => {
    const csv = buildReportCsv(
      makeReport({
        movers: [{ assetId: 'a1', name: '相机, "旧"', from: 8000, to: 9000, delta: 1000 }],
      })
    );
    expect(csv).toContain('"相机, ""旧"""');
  });
});

describe('报告导出 HTML', () => {
  test('标题和三个分区都在，可打印', () => {
    const html = buildReportHtml(makeReport(), '¥');
    expect(html).toContain('2026年12月 资产报告');
    expect(html).toContain('<h2>逐月净值</h2>');
    expect(html).toContain('<h2>期末分类占比</h2>');
    expect(html).toContain('<h2>最大变动</h2>');
    expect(html).toContain('¥112000.00');
  });

  test('缺数据的月份在脚注里说明，不插值', () => {
    const html = buildReportHtml(
      makeReport({
        trend: [{ month: '2026-12', netWorth: null, hasData: false }],
        monthsWithoutData: ['2026-12'],
      }),
      '¥'
    );
    expect(html).toContain('无数据');
    expect(html).toContain('报告未做插值');
  });

  test('资产名里的尖括号不会破坏 HTML', () => {
    const html = buildReportHtml(
      makeReport({
        movers: [{ assetId: 'a1', name: '<b>相机</b>', from: 8000, to: 9000, delta: 1000 }],
      }),
      '¥'
    );
    expect(html).toContain('&lt;b&gt;相机&lt;/b&gt;');
  });
});

describe('落盘与分享', () => {
  beforeEach(() => {
    (FileSystem.writeAsStringAsync as jest.Mock).mockClear();
    (Sharing.shareAsync as jest.Mock).mockClear();
    (Sharing.isAvailableAsync as jest.Mock).mockResolvedValue(true);
  });

  test('文件名带期间起止', () => {
    expect(reportFileName(makeReport(), 'csv')).toBe('worthbase_report_2026-12-01_2026-12-31.csv');
  });

  test('先写文件再拉分享面板', () => {
    return exportReport(makeReport(), 'csv', '¥').then((path) => {
      expect(path).toBe('/docs/worthbase_report_2026-12-01_2026-12-31.csv');
      expect(FileSystem.writeAsStringAsync).toHaveBeenCalledTimes(1);
      expect(Sharing.shareAsync).toHaveBeenCalledTimes(1);
    });
  });
});
