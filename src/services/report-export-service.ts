/**
 * 报告导出（REQ-2.2）
 * 只出 CSV 和可打印的 HTML：项目里没装 expo-print，PDF 让用户在浏览器里打印。
 * 文件先落盘再交给分享面板，生成失败也不会把半截文件塞给用户。
 */

import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import type { PeriodReport } from '@/engine/ReportBuilder';
import { AssetCategoryLabels } from '@/types/enums';

export type ReportFormat = 'csv' | 'html';

const docDir = (FileSystem as any).documentDirectory as string;

function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return '';
  return n.toFixed(2);
}

function csvCell(value: string | number): string {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function csvLine(cells: (string | number)[]): string {
  return cells.map(csvCell).join(',');
}

/** 报告 → CSV。开头带 BOM，Excel 直接双击打开中文不乱码 */
export function buildReportCsv(report: PeriodReport): string {
  const lines: string[] = [];

  lines.push(csvLine(['WorthBase 报告', report.periodLabel]));
  lines.push(csvLine(['期间', `${report.startDate} ~ ${report.endDate}`]));
  lines.push(csvLine(['期初净资产', money(report.openingNetWorth)]));
  lines.push(csvLine(['期末净资产', money(report.closingNetWorth)]));
  lines.push(csvLine(['变化金额', money(report.change)]));
  lines.push(csvLine(['变化率(%)', report.changeRate === null ? '' : report.changeRate.toFixed(2)]));
  lines.push(csvLine(['持有成本合计', money(report.holdingCostTotal)]));
  lines.push('');
  lines.push(csvLine(['逐月净值']));
  lines.push(csvLine(['月份', '净资产']));
  for (const point of report.trend) {
    lines.push(csvLine([point.month, point.hasData ? money(point.netWorth) : '无数据']));
  }
  lines.push('');
  lines.push(csvLine(['期末分类占比']));
  lines.push(csvLine(['分类', '价值占比(%)', '金额', '月持有成本', '成本占比(%)']));
  for (const row of report.allocation) {
    lines.push(
      csvLine([
        AssetCategoryLabels[row.category] ?? '其他',
        row.valueShare.toFixed(1),
        money(row.value),
        money(row.monthlyCost),
        row.costShare.toFixed(1),
      ])
    );
  }
  lines.push('');
  lines.push(csvLine(['最大变动']));
  lines.push(csvLine(['资产', '期初估值', '期末估值', '变动']));
  for (const mover of report.movers) {
    lines.push(csvLine([mover.name, money(mover.from), money(mover.to), money(mover.delta)]));
  }
  if (report.monthsWithoutData.length > 0) {
    lines.push('');
    lines.push(csvLine(['备注', `${report.monthsWithoutData.join('、')} 没有快照，未做插值`]));
  }

  return '\uFEFF' + lines.join('\n');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function htmlRow(cells: string[], head = false): string {
  const tag = head ? 'th' : 'td';
  return `<tr>${cells.map((c) => `<${tag}>${escapeHtml(c)}</${tag}>`).join('')}</tr>`;
}

/** 报告 → 可打印的 HTML，A4 版式，浏览器里 Ctrl+P 就能存成 PDF */
export function buildReportHtml(report: PeriodReport, currencySymbol: string): string {
  const netWorthLine =
    report.change === null
      ? '期初无记录，无法计算变化'
      : `${report.change >= 0 ? '+' : ''}${report.change.toFixed(2)}（${
          report.changeRate === null ? '—' : report.changeRate.toFixed(1) + '%'
        }）`;

  const trendRows = report.trend
    .map((point) => htmlRow([point.month, point.hasData ? `${currencySymbol}${(point.netWorth ?? 0).toFixed(2)}` : '无数据']))
    .join('');

  const allocationRows = report.allocation
    .map((row) =>
      htmlRow([
        AssetCategoryLabels[row.category] ?? '其他',
        `${row.valueShare.toFixed(1)}%`,
        `${currencySymbol}${row.value.toFixed(2)}`,
        `${currencySymbol}${row.monthlyCost.toFixed(2)}`,
      ])
    )
    .join('');

  const moverRows = report.movers
    .map((mover) =>
      htmlRow([
        mover.name,
        `${currencySymbol}${mover.from.toFixed(2)}`,
        `${currencySymbol}${mover.to.toFixed(2)}`,
        `${mover.delta >= 0 ? '+' : ''}${mover.delta.toFixed(2)}`,
      ])
    )
    .join('');

  const missingNote =
    report.monthsWithoutData.length > 0
      ? `<p class="note">${escapeHtml(report.monthsWithoutData.join('、'))} 没有净值快照，报告未做插值。</p>`
      : '';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>WorthBase ${escapeHtml(report.periodLabel)} 报告</title>
<style>
  body { font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; color: #2d3436; margin: 32px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .sub { color: #636e72; font-size: 12px; margin-bottom: 20px; }
  h2 { font-size: 15px; margin: 20px 0 8px; border-left: 3px solid #6c5ce7; padding-left: 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border-bottom: 1px solid #e5e5e5; padding: 6px 8px; text-align: left; }
  th { background: #f5f5f5; font-weight: 600; }
  .summary { font-size: 13px; line-height: 1.9; }
  .note { font-size: 11px; color: #636e72; margin-top: 8px; }
  .foot { font-size: 10px; color: #b2bec3; margin-top: 24px; }
  @media print { body { margin: 12mm; } h2 { break-after: avoid; } }
</style>
</head>
<body>
<h1>${escapeHtml(report.periodLabel)} 资产报告</h1>
<div class="sub">${escapeHtml(report.startDate)} ~ ${escapeHtml(report.endDate)}，共 ${report.monthCount} 个月</div>
<div class="summary">
  期初净资产：${report.openingNetWorth === null ? '无记录' : currencySymbol + report.openingNetWorth.toFixed(2)}<br>
  期末净资产：${report.closingNetWorth === null ? '无记录' : currencySymbol + report.closingNetWorth.toFixed(2)}<br>
  期间变化：${netWorthLine}<br>
  持有成本合计：${currencySymbol}${report.holdingCostTotal.toFixed(2)}
</div>
<h2>逐月净值</h2>
<table>${htmlRow(['月份', '净资产'], true)}${trendRows}</table>
${missingNote}
<h2>期末分类占比</h2>
<table>${htmlRow(['分类', '占比', '金额', '月持有成本'], true)}${allocationRows}</table>
<h2>最大变动</h2>
<table>${htmlRow(['资产', '期初', '期末', '变动'], true)}${moverRows}</table>
<div class="foot">由 WorthBase 生成于 ${new Date().toISOString().substring(0, 10)}</div>
</body>
</html>`;
}

export function reportFileName(report: PeriodReport, format: ReportFormat): string {
  return `worthbase_report_${report.startDate}_${report.endDate}.${format}`;
}

/** 写文件并拉分享面板，返回落盘路径 */
export async function exportReport(
  report: PeriodReport,
  format: ReportFormat,
  currencySymbol: string
): Promise<string> {
  const content = format === 'csv' ? buildReportCsv(report) : buildReportHtml(report, currencySymbol);
  const filePath = `${docDir}${reportFileName(report, format)}`;
  await FileSystem.writeAsStringAsync(filePath, content, { encoding: FileSystem.EncodingType.UTF8 });

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(filePath, {
      mimeType: format === 'csv' ? 'text/csv' : 'text/html',
      dialogTitle: `${report.periodLabel} 报告`,
    });
  }

  return filePath;
}

export const ReportExportService = { exportReport, buildReportCsv, buildReportHtml, reportFileName };
