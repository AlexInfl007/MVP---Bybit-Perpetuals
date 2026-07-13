# Axiom Flow — Bybit Liquidity Terminal

Аналитический MVP для публичных данных Bybit USDT Perpetuals. Терминал показывает реальные market data, ищет два объяснимых closed-candle setup и проверяет ту же торговую логику на хронологическом backtest. Это исследовательский инструмент, а не торговая рекомендация и не гарантия результата.

## Быстрый запуск

Требования: Node.js 22+, npm.

```bash
npm ci
npm run dev
```

Откройте `http://localhost:3000`. API-ключ не нужен. Переменных окружения сейчас нет.

Полная проверка: `npm run check`. После `npm run build` standalone production server запускается через `npm start`. Отдельные проверки: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.

## Архитектура

1. `api/market` получает и валидирует публичные Bybit V5 ответы.
2. `normalizeCandles` сортирует, дедуплицирует и отбрасывает invalid/open candles.
3. `market.ts` рассчитывает EMA, ATR, режим и единый pipeline кандидата.
4. `detectCandidate` используется и live-анализом, и `backtest-engine.ts`.
5. Backtest входит только на open следующей свечи, считает издержки и формирует train/validation/test + walk-forward отчёт.
6. UI разделяет биржевые значения, расчётные признаки, diagnostics и data health.

Все параметры находятся в `src/lib/strategy-config.ts` и имеют `strategyVersion`/`parameterVersion`.

## Источники данных

REST Bybit V5: klines; ticker, volume, turnover, funding и OI snapshot; order book; open-interest history с периодом timeframe; long/short account ratio; funding history; recent public trades.

WebSocket: ticker, order book snapshot/delta и текущая kline. Он используется для live-отображения, но подтверждённый setup рассчитывается только по закрытым свечам. Optional-источник может перейти в `degraded`; отсутствие critical klines/ticker блокирует новый сигнал. Фиктивных fallback-данных нет.

## Стратегии и режимы

- `LIQUIDITY_RECLAIM_LONG`: sweep ниже 30-candle low, возврат и close выше уровня, растущий объём.
- `MOMENTUM_BREAKOUT_LONG`: close выше 30-candle high с подтверждённым объёмом.

Pipeline проверяет formation, volume, regime, ATR и risk/reward. Режимы: восходящий/нисходящий тренд, range, low/high volatility, volatility expansion и uncertain. Score — объяснимый индекс совпадения правил, **не калиброванная вероятность**.

## Backtest methodology

- Единственный детектор setup для live и history.
- Сигнал после close; модельный вход — следующий candle open.
- Stop по signal low и ATR, target 2R, максимум 12 свечей.
- Если stop и target затронуты одной свечой, первым считается stop.
- Round trip включает 6 bps fee, 2 bps slippage и 1 bps half-spread на сторону.
- Funding пока не включён: требуется точное сопоставление funding timestamps с holding interval.
- Хронологическое разбиение: 60% train, 20% validation, 20% untouched test.
- Дополнительно выполняются три expanding-window walk-forward fold.
- Отчёт содержит expectancy, profit factor, net R, drawdown, win/loss и breakdown по setup/regime.

Параметры фиксированы до просмотра untouched test. Отрицательные или недостаточные результаты показываются как `REJECT`/`INSUFFICIENT_SAMPLE`, а не скрываются. Репозиторий не содержит подобранного «лучшего периода».

## Data health и lifecycle

Статусы данных: `loading`, `live`, `stale`, `degraded`, `error`. Diagnostics показывает каждый gate и причину отказа. Confirmed signal сохраняет source candle, entry/stop/target, причины, score и версии стратегии/параметров.

Текущий persistence adapter использует `localStorage` и переживает reload. На каждом свежем REST snapshot lifecycle детерминированно обновляется в `ACTIVE`, `CLOSED`, `INVALIDATED` или `EXPIRED`. Адаптер вынесен за `SignalRepository`, поэтому production DB можно добавить без изменения аналитики. Серверная multi-user история и reconciliation после выключенного клиента остаются следующей обязательной итерацией.

## API и эксплуатация

- `GET /api/health` — liveness.
- `GET /api/ready` — readiness конфигурации.
- `GET /api/market?symbol=BTCUSDT&interval=15` — market snapshot + source health.
- `GET /api/backtest?symbol=BTCUSDT&interval=15` — historical report.

Symbol/timeframe ограничены whitelist. API имеют best-effort in-memory rate limit, request ID, safe errors, timeout и exponential backoff с jitter. Для нескольких serverless instances нужен distributed rate limiter.

Docker: `docker compose up --build`.

## History, MTF and chart architecture

- `GET /api/history` serves a bounded visible page (900 initially, 1,000 per lazy page); the browser buffer is capped at 5,000 candles.
- `GET /api/analysis` calculates closed-candle multi-timeframe context on the server. Default windows are 500 local, 2,000 medium and 7,500 macro candles.
- `GET /api/backtest?...&candles=15000|30000|50000` paginates Bybit in 1,000-candle pages and returns metrics instead of the full candle set.
- Timeframe plans are explicit in `TIMEFRAME_PLANS`: 15m uses 4h/1h context and 5m confirmation; 5m uses 1h/15m context and 1m confirmation.
- Liquidity outputs are hypotheses. Every level includes provenance, timestamp, age, touches, sweeps, distance, relevance, lifecycle status and explanatory reasons.
- Lightweight Charts provides wheel zoom, drag pan, price-scale drag, mobile pinch, crosshair, OHLCV, live price, countdown, fullscreen and lazy left-edge loading. Viewport and layer preferences are not reset by price updates.

Vercel: импортируйте репозиторий как Next.js project; build command `npm run build`. Railway/Docker: используйте Dockerfile и probes `/api/health`, `/api/ready`. Исходящий HTTPS/WSS к `api.bybit.com` и `stream.bybit.com` должен быть разрешён.

## Troubleshooting

- `Market data unavailable`: проверьте доступ к Bybit и региональные/network ограничения; приложение не подменит ошибку demo-ценами.
- `INSUFFICIENT_SAMPLE`: расширяйте историю; не снижайте quality threshold ради количества сделок.
- WebSocket `stale/reconnecting`: новые сигналы при stale critical data приостановлены.
- PowerShell блокирует `npm.ps1`: используйте `npm.cmd run dev`.

## Известные ограничения

- Нет автоторговли и приватных API.
- Scanner пока анализирует выбранный рынок, а не параллельно все инструменты.
- Funding cost не включён в PnL.
- Нет серверной БД и reconciliation фактических outcomes.
- In-memory rate limit не глобален в serverless.
- SVG chart не заменяет полнофункциональный charting engine.
- Историческая устойчивость стратегии не заявляется без достаточного untouched OOS результата.
