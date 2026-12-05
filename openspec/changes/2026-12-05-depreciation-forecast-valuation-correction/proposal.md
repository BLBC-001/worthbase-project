## Why

调研结论（REQ-3 组）：

1. **卖得太晚是真实痛点**：Q5 显示 25% 的用户经常纠结于「卖得太晚」，Q9 显示 81.25% 的用户认为「折旧预测 + 出售窗口建议」有用。目前 App 只会算已发生的持有成本（往回看），完全不会预测未来的资产价值与继续持有的成本，用户只能凭感觉决定什么时候卖。
2. **预测会偏离二手行情**：Q13 显示 56.25% 的用户需要手动修正当前估值，另有 6.25% 希望自己设置折旧率参数。纯按摊销策略推出来的价值曲线必然与真实二手行情有偏差，若不能修正，预测反而误导人。

## What Changes

- **REQ-3.1 折旧预测与出售窗口**：资产详情页新增「折旧预测与出售窗口」区块。按资产的折旧策略（预期寿命→线性到 0；残值→线性到残值；不分摊→恒定；简单线性→无曲线）预测未来 24 个月的资产价值，同时按当前月度持有成本外推累计持有成本，双曲线对照；并给出出售窗口建议——「价值悬崖月」（跌破当前估值 30%）与「成本反超月」（累计持有成本超过剩余价值）两个信号中更早的一个。
- **REQ-3.2 手动估值修正**：新增「手动修正估值」弹窗。展示「策略预测当前值 vs 当前估值」的偏离额与比例；用户可按二手行情输入修正估值（写入估值历史，预测曲线以修正值为锚点重新计算）；可选设置年折旧率（预设 5%/10%/15%/20% 或自定义，存 `assets.annual_depreciation_rate`，预测改为指数衰减）。修正只改锚点，不改购入价与摊销参数。

## Capabilities

### New Capabilities
- `depreciation-forecast`: 按折旧策略预测未来价值与累计持有成本，并给出出售窗口建议

### Modified Capabilities
- `asset-management`: 手动估值修正（含可选自定义年折旧率参数）

## Impact

- **数据库**: `assets` 表新增 `annual_depreciation_rate REAL` 列，migration v13（PRAGMA 探测幂等 + sqlite_master 防御）；`CURRENT_VERSION` 12 → 13
- **数据模型**: `Asset` 新增 `annualDepreciationRate: number | null`；新增 `DepreciationForecast` / `DepreciationForecastPoint` / `SellWindowAdvice` / `DepreciationValueModel` 计算类型
- **计算引擎**: 新增纯同步 `DepreciationForecastCalculator`（不碰数据库，持有成本与手动估值由调用方注入）；锚点优先级：最新估值记录 > currentValuation > 策略推算值
- **存储**: `useAssetStore.correctValuation(id, valuation, rate)` —— 写估值历史 + 更新 currentValuation 与 annualDepreciationRate
- **UI**: 新组件 `DepreciationForecastCard`（双曲线图 + 建议横幅 + 摘要行 + 修正入口）、`ValuationCorrectionSheet`（偏离对照 + 估值输入 + 折旧率预设/自定义）；`AssetDetailModal` 在持有成本区块下方接入（仅使用中的资产）
- **导入/导出**: 导出自动携带 annualDepreciationRate；导入对旧备份（无该字段）回落 null（跟随折旧策略）
- **README/CHANGELOG**: 无需改动（未发版）

## Decisions

- **简单线性不定义价值曲线**：该策略的语义是成本分摊（购入价 ÷ 已持有月数），不是价值衰减模型。强行画一条曲线反而是编数据。因此该策略下价值预测显示「不可用」，引导用户设置年折旧率或手动修正（这正是 REQ-3.2 的入口）。
- **锚点不动购入价**：修正估值只重新锚定预测曲线，不修改 purchasePrice / 摊销参数——持有成本口径保持不变，避免一个修正动作牵动全部历史计算。
- **出售窗口 = 两个「卖晚了」信号的更早者**：价值悬崖（锚点 × 30%）是「卖不出好价」的信号，成本反超是「越持越亏」的信号；窗口终点取两者中更早的月份，起点固定为现在（价值只会下跌时等待没有收益）。
