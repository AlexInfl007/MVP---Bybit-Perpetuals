# Technical audit and implementation report

## Первоначальные критические проблемы

- Live-сигналы были скрыто заблокированы до ручного открытия Backtest и получения `PASS`.
- Live и backtest использовали разные setup/filters; OOS gate не валидировал live-логику.
- Незакрытая свеча попадала в подтверждение, а REST rows разворачивались без validation/dedup/gap checks.
- Backtest имел только 70/30 split, без validation, untouched test и walk-forward; baseline не учитывал издержки и иначе разрешал same-candle stop/target.
- Bybit boundary не имел jitter/429 handling и строгой row validation; OI period не соответствовал timeframe.
- Не было candidate diagnostics, per-source health, signal metadata и persistence после reload.
- UI имел принудительную минимальную ширину 1100px.

## Исправлено

- Введены единые versioned config, normalization, regime и `detectCandidate` для live/backtest.
- Подтверждение выполняется только по закрытым свечам; backtest entry — следующий open.
- Добавлены train/validation/untouched test, expanding walk-forward, costs и conservative fills.
- Расширены Bybit sources и graceful degradation; добавлены rate limit, timeout, backoff+jitter, request IDs, health/readiness.
- Добавлены Diagnostics/Data Health, persistent signal metadata, lifecycle reconciliation, chart scales/tooltips/risk levels и responsive breakpoints.
- Добавлены численные fixture tests для normalization, indicators, setups, look-ahead, fills и metrics.

## Неподтверждённые и оставшиеся области

- Среда аудита не имела исходящего доступа к Bybit: `/api/market` честно вернул 502. Поэтому фактические OOS-метрики не заявляются.
- Browser runner не смог подключиться к host-local dev server; HTTP `/`, health и validation routes проверены напрямую.
- Нужны production DB adapter, lifecycle reconciliation, funding-aware PnL, multi-symbol scanner и distributed rate limit.
- Стратегия может показать отрицательный OOS результат; инфраструктура отображает его без подбора test-периода.
