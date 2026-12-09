## 1. 数据模型与迁移

- [x] 1.1 `types/models.ts`：`Asset` 新增 `annualDepreciationRate: number | null`；新增 `DepreciationValueModel` / `DepreciationForecastPoint` / `DepreciationForecast` / `SellWindowAdvice` 计算类型
- [x] 1.2 `db/migrations.ts`：migration v13（`assets.annual_depreciation_rate REAL`，PRAGMA 幂等 + sqlite_master 防御），`CURRENT_VERSION` → 13
- [x] 1.3 `db/schema.ts`：assets DDL 同步新列
- [x] 1.4 `db/asset-repository.ts`：row 映射、INSERT、update 白名单
- [x] 1.5 `services/import-service.ts`：导入旧备份无该字段时回落 null

## 2. 计算引擎（REQ-3.1）

- [x] 2.1 新增 `engine/DepreciationForecastCalculator.ts`：`resolveValueModel` / `getStrategyCurrentValue` / `projectValue` / `computeForecast`（纯同步）
- [x] 2.2 五种价值模型：custom-rate / linear-to-zero / linear-to-residual / flat / unavailable
- [x] 2.3 累计持有成本外推 + 价值悬崖月 + 成本反超月 + 三态出售窗口（sell-by / no-pressure / unavailable）

## 3. 存储（REQ-3.2）

- [x] 3.1 `stores/asset-store.ts`：新增 `correctValuation(id, valuation, annualDepreciationRate?)`（写估值历史 + currentValuation + 折旧率）

## 4. UI

- [x] 4.1 新增 `components/DepreciationForecastCard.tsx`：建议横幅、双曲线图、摘要行、修正入口
- [x] 4.2 新增 `components/ValuationCorrectionSheet.tsx`：偏离对照、估值修正输入、折旧率预设/自定义
- [x] 4.3 `components/AssetDetailModal.tsx`：使用中资产在持有成本下方接入卡片；`AddAssetModal` 保存路径携带/保留 `annualDepreciationRate`

## 5. 测试

- [x] 5.1 新增 `__tests__/depreciation-forecast.test.ts`：模型解析、各策略价值曲线、锚点优先级、成本外推、出售窗口、折旧率归一化、仓储 round-trip、migration v12→v13
- [x] 5.2 既有测试适配：`usable-assets.test.ts` 迁移断言 12 → 13；各 makeAsset 辅助补 `annualDepreciationRate: null`
- [x] 5.3 全量 `npm test` + `npx tsc --noEmit` 通过（见 PR 描述）

## 6. OpenSpec

- [x] 6.1 本 change 目录：proposal / design / tasks / specs/asset-management delta
