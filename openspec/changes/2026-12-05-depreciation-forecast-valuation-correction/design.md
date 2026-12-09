# REQ-3 折旧预测与出售窗口 / 手动估值修正 — 设计文档

## D1. 价值模型（按折旧策略）

`DepreciationForecastCalculator.resolveValueModel(asset)` 决定未来价值曲线怎么画：

| 优先级 | 条件 | 模型 | 公式（m = 未来月偏移） |
| --- | --- | --- | --- |
| 1 | `annualDepreciationRate ∈ (0,1)` | `custom-rate` | `anchor × (1 − rate)^(m/12)`（指数衰减，月折减） |
| 2 | 摊销策略 = 预期寿命 | `linear-to-zero` | `anchor × max(0, 1 − m/remaining)`，remaining = 寿命 − 已持有月数 |
| 3 | 摊销策略 = 残值分摊 | `linear-to-residual` | `max(floor, anchor − (anchor − floor) × min(1, m/remaining))`，floor = residualValue |
| 4 | 摊销策略 = 不分摊 | `flat` | `anchor`（恒定） |
| 5 | 摊销策略 = 简单线性 | `unavailable` | 无曲线：只预测成本，价值点投影为 null |

已持有月数沿用 `strategies/AmortizationStrategy.monthsBetween`（含起始月，最小 1）——
与持有成本口径完全一致，避免两套月数打架。

## D2. 锚点（手动估值优先，REQ-3.2 的核心）

```
anchorValue = latestValuation（估值历史最后一条）
           ?? asset.currentValuation
           ?? getStrategyCurrentValue(asset, now)
```

- `getStrategyCurrentValue` 按策略推算今天的价值（预期寿命/残值用线性位置，其余取购入价）。
- 用户修正估值后，曲线从新锚点沿同一模型重新计算——**不改购入价、不改摊销参数**，
  持有成本与历史口径不受影响。这正是「预测偏离二手行情时手动修正」的语义。

## D3. 累计持有成本外推

```
cumulativeCost(m) = accumulatedCost + monthlyCost × m
```

两个输入都来自 `HoldingCostCalculator.calculate`（`accumulatedTotal` / `monthlyTotal`），
由 UI 算好后注入，引擎保持纯同步、不碰数据库。外推假设未来月度成本不变（近似口径，
在卡片文案与 spec 中如实说明）。

## D4. 出售窗口

针对 Q5「卖得太晚」的两个信号：

1. **价值悬崖月 cliffMonth**：第一个满足 `value(m) ≤ max(anchor × 30%, 策略残值)` 的月份
   ——之后卖不出好价。残值分摊的悬崖线不低于残值（残值本来就是用户预期的地板价）。
2. **成本反超月 costOverValueMonth**：第一个满足 `cumulativeCost(m) ≥ value(m)` 的月份
   ——累计持有成本超过届时剩余价值，越持越亏。仅在确实存在持有成本时计算（避免 0 ≥ 0 退化）。

窗口结论三态：

- `sell-by`（价值严格下跌）：起点固定为 0（等待没有收益），终点 = 两个信号中更早的一个；
  两个信号都没有 → 终点 null（「预测期内持续下跌」）。
- `no-pressure`（价值恒定）：无价值侧压力；成本反超月仍单独提示。
- `unavailable`（简单线性且无自定义率）：提示设置折旧率或修正估值（REQ-3.2 入口）。

## D5. 持久化与迁移

- `assets.annual_depreciation_rate REAL`（NULL = 跟随策略）。
- migration v13：`PRAGMA table_info(assets)` 探测 + `ALTER TABLE ADD COLUMN`（幂等），
  并先查 `sqlite_master` 防御极老/合成测试库没有 assets 表的情况。符合 CLAUDE.md
  的安全迁移白名单（ALTER ADD COLUMN / CREATE TABLE IF NOT EXISTS）。
- `schema.ts` 同步列；`asset-repository.ts` 行映射 / INSERT / update 白名单同步。

## D6. UI 结构

```
AssetDetailModal（使用中资产，持有成本区块下方）
└── DepreciationForecastCard
    ├── 建议横幅（sell-by / no-pressure / unavailable 三态配色）
    ├── LineChart 双数据集（预测价值 primary / 累计持有成本 warning）
    ├── 摘要行（当前估值、偏离、12 个月预测、出售窗口、成本反超）
    ├── 「手动修正估值」按钮
    └── ValuationCorrectionSheet（AppBottomSheet）
        ├── 策略预测当前值 vs 当前估值（偏离额/比例）
        ├── 修正估值输入
        ├── 年折旧率：跟随策略 / 5% / 10% / 15% / 20% / 自定义（0~100% 校验）
        └── 保存 → correctValuation → 刷新详情与资产列表
```

嵌套 BottomSheet 沿用 AssetDetailModal 已有的「更新估值」模式。

## D7. 边界与刻意不做

- 折旧率非法值（≤0、≥1、NaN）一律回落 null（视为未设置），不抛错。
- `monthlyCost` / `accumulatedCost` 负值按 0 处理；`horizonMonths` 最小 1。
- 不做「升值」预测（不动产/贵金属行情不在 REQ-3 范围）；贵金属实时参考价已有独立功能。
- 不出售提醒（推送/通知）——本轮只做详情页内的窗口建议。
- 修改年折旧率不改写估值历史——修正本身走既有 `valuation_history`，图表自然带上修正点。
