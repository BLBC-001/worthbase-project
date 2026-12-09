## ADDED Requirements

### Requirement: Depreciation forecast by strategy
The system SHALL forecast the future value of an active asset for each of the next 24 months according to its depreciation model. The model SHALL be resolved as follows: a custom annual depreciation rate (see 手动估值修正) takes precedence; otherwise 预期寿命分摊 decays linearly from the anchor value to 0 over the remaining lifespan, 残值分摊 decays linearly from the anchor value to the residual value and then stays at the residual, and 不分摊 keeps the value flat. The anchor value SHALL be the latest recorded valuation, falling back to the asset's current valuation, falling back to the strategy-implied current value. The system SHALL ALSO extrapolate the cumulative holding cost for each month as `current accumulated holding cost + current monthly holding cost × months ahead`.

#### Scenario: Linear decay to zero
- **WHEN** an asset with 预期寿命分摊 has purchase_price ¥12,000, expected_lifespan 36 months, has been held 12 months (anchor ¥8,000, remaining 24 months), and no manual valuations exist
- **THEN** the forecast shows ¥6,000 at 6 months ahead, ¥4,000 at 12 months ahead, and ¥0 at 24 months ahead

#### Scenario: Residual value floor
- **WHEN** an asset with 残值分摊 has residual_value ¥2,000 and anchor ¥8,666.67 (remaining 24 months)
- **THEN** the forecast decays toward ¥2,000 and never projects below ¥2,000

#### Scenario: Simple linear has no value curve
- **WHEN** an asset uses 简单线性分摊 and has no custom annual depreciation rate
- **THEN** no value forecast is produced (the section explains why), while the cumulative holding cost extrapolation is still shown

### Requirement: Sell window advice
The system SHALL derive a sell-window recommendation for the asset's forecast. The value cliff month SHALL be the first month where the projected value falls to at most `max(anchor × 30%, residual value)`. The cost-over-value month SHALL be the first month where the extrapolated cumulative holding cost reaches the projected value (computed only when holding costs are positive). When the projected value strictly decreases, the system SHALL advise selling promptly, with the window ending at the earlier of the two signal months (null when neither occurs within the horizon). When the value is flat, the system SHALL report no value-side pressure while still surfacing the cost-over-value month when it exists.

#### Scenario: Sell before the cliff
- **WHEN** an asset with anchor ¥8,000, 24 remaining months and no holding costs is forecast
- **THEN** the system reports a sell window from now through month 17 (first month at or below ¥2,400)

#### Scenario: Cost crosses value before the cliff
- **WHEN** the same asset has ¥400/month holding cost
- **THEN** the cumulative cost first reaches the projected value at month 11, and the sell window ends at month 11 (earlier than the month-17 cliff)

### Requirement: Manual valuation correction
The system SHALL let the user manually correct the current valuation of an active asset. The correction sheet SHALL display the deviation between the strategy-implied current value and the current valuation (amount and percentage). Saving SHALL record a valuation history entry, update the current valuation, and re-anchor the depreciation forecast from the corrected value, without modifying the purchase price or the amortization parameters.

#### Scenario: Correct a deviated forecast
- **WHEN** the strategy-implied current value is ¥8,000 but the second-hand market suggests ¥5,000, and the user corrects the valuation to ¥5,000
- **THEN** a ¥5,000 valuation history entry is recorded and the forecast is recalculated from the ¥5,000 anchor

### Requirement: Custom annual depreciation rate
The system SHALL allow the user to optionally set a custom annual depreciation rate (a percentage strictly between 0 and 100) for the forecast, stored per asset. When set, the value forecast SHALL use exponential decay `anchor × (1 − rate)^(months/12)` regardless of the amortization strategy; when cleared or absent, the strategy curve is used. Invalid rates SHALL be rejected in the UI and treated as unset by the engine.

#### Scenario: Exponential decay with custom rate
- **WHEN** an asset with anchor ¥8,000 has a custom annual depreciation rate of 12%
- **THEN** the 12-month-ahead forecast is ¥8,000 × 0.88 = ¥7,040 and the 24-month-ahead forecast is ¥8,000 × 0.88²

#### Scenario: Invalid rate falls back to strategy
- **WHEN** a stored rate is 0, negative, 1, or greater than 1
- **THEN** the engine ignores it and uses the amortization strategy curve

#### Scenario: Old backups without the rate
- **WHEN** a backup exported before this feature is imported
- **THEN** the asset's annual depreciation rate is null and the forecast follows the amortization strategy
