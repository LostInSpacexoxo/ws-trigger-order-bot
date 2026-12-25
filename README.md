# ws-trigger-order-bot

Install the Node 20+ CLI or the TypeScript ESM library from GitHub.

```sh
npm install -g github:LostInSpacexoxo/ws-trigger-order-bot
npm install github:LostInSpacexoxo/ws-trigger-order-bot
```

> **Hyperliquid live-write notice**
>
> Live Hyperliquid writes can set the referral code `SIEBLY` and trigger main-wallet approval of a **0.1% builder fee**. The CLI prints this notice to stderr before accessing a targeted Hyperliquid account in live mode.

Watch a venue's bid, ask, mid or last trade and place a limit or immediate-or-cancel order on another venue when a condition fires. Public feeds and order planning work without credentials. Execution defaults to a journaled simulation. The bot uses the Siebly SDKs because they make request signing, WebSocket reconnects and TypeScript types easy to use. The SDKs supply their built-in broker and referral attribution.

## Watch a market

```sh
ws-trigger-order-bot watch --watch-exchange binance --market spot --symbol BTC/USDT --cycles 10

ws-trigger-order-bot watch --watch-exchange hyperliquid --market perp --symbol BTC/USDC \
  --trigger price-below --field bid --threshold 90000 --duration-ms 60000

ws-trigger-order-bot watch --watch-exchange binance --market spot --symbol BTC/USDT \
  --trigger pct-move --field mid --direction down --move-bps 25 --duration-ms 60000

ws-trigger-order-bot watch --watch-exchange binance,bybit --symbol BTC/USDT \
  --trigger spread-above --spread-source bbo --spread-bps 12 --absolute --duration-ms 60000
```

Each output line is a JSON event. `--cycles` counts normalized ticks across the subscribed feeds. `--duration-ms` bounds observation even when a feed is quiet. Add `--rest-fallback` to poll the public snapshot every two seconds while a venue's WebSocket is quiet. A trade-only tick carries `last`. Book ticks carry the available `bid` and `ask`.

A price trigger needs a previous observation on the other side of the threshold or at equality. A percentage move uses the first qualifying tick on each venue as its baseline. For example, 25 bps means 0.25%. A spread sells venue A and buys venue B. Its value in bps is `10000 × (sell − buy) / buy`. The default uses mids. BBO uses the sell bid and buy ask, and `--absolute` also evaluates the reverse trade. A spread can fire on its first complete pair of quotes. Subsequent triggers need the condition to clear and become true again. The evaluator ignores stale quotes older than ten seconds.

## Plan, execute and inspect

This example watches the Binance mid cross above 95,000 USDT, then prices a Gate buy against the current Gate ask.

```sh
ws-trigger-order-bot plan --watch-exchange binance --symbol BTC/USDT \
  --trigger price-above --threshold 95000 --action-exchange gate --side buy --size 0.001 --tif IOC

ws-trigger-order-bot run --watch-exchange binance --symbol BTC/USDT \
  --trigger price-above --threshold 95000 --action-exchange gate --side buy --size 0.001 --tif IOC \
  --journal orders.jsonl --duration-ms 60000

ws-trigger-order-bot status --journal orders.jsonl
ws-trigger-order-bot cancel --journal orders.jsonl
```

`plan` checks the watched instruments and fetches the target instrument rules and quote. `run` fetches rules and the target quote again at execution. The target inherits the watched symbol and market unless `--action-symbol` or `--action-market` is supplied. Supply `--price` for an explicit limit. Prices round down for buys and up for sells, and quantities round down to whole lot increments. Both GTC and IOC orders carry a limit price. A simulated outcome records the plan without assuming a fill.

Observed CLI output from the offline Gate fixture, with an ask of 100.10 and a size increment of 0.001, for `plan --watch-exchange gate --symbol BTC/USDT --trigger price-above --threshold 100 --side buy --size 0.1259`:

```json
{"type":"plan","live":false,"plan":{"exchange":"gate","market":"spot","symbol":"BTC/USDT","side":"buy","size":"0.125","price":"100.1","tif":"GTC","notional":"12.5125"}}
```

To reproduce a local, keyless journal inspection with a fresh filename:

```sh
ws-trigger-order-bot cancel --journal example-orders.jsonl
ws-trigger-order-bot status --journal example-orders.jsonl
```

Observed output:

```jsonl
{"type":"cancel","orders":[]}
{"type":"status","triggers":0,"dryRun":{"triggers":0,"cooldownUntil":0,"coolingDown":false,"unacknowledged":0,"acknowledgedOpen":0},"live":{"triggers":0,"cooldownUntil":0,"coolingDown":false,"unacknowledged":0,"acknowledgedOpen":0},"orders":[]}
```

### Limits and order units

| Option | Default | Enforcement |
| --- | ---: | --- |
| `--max-notional-usd` | 250 | Rounded size × contract multiplier × the higher of limit and executable quote |
| `--max-slippage-bps` | 30 | Maximum adverse price distance from the target ask for a buy or bid for a sell |
| `--max-open-orders` | 2 | Outstanding journal intents plus other visible open orders on the target instrument in live mode |
| `--max-triggers` | 1 | Intent budget per journal and execution mode, including unacknowledged submissions |
| `--cooldown-ms` | 60000 | Time between accepted triggers, preserved in the journal |

Use `BASE/QUOTE` symbols. Order caps support USD, USDC and USDT quotes and value each quote unit at one USD. Fees and stablecoin price deviations are outside this calculation. `--size` uses venue order units. Spot uses base units. Gate, KuCoin, OKX, HTX and Coinbase Global linear perpetuals use contracts. Kraken linear futures use their instrument contract size. Binance USD-M, Bybit linear, Bitget USDT futures and Hyperliquid perps use base units. Linear products depend on venue listings. Examples include `BTC/USDC` for Hyperliquid or Coinbase Global perps and `BTC/USD` for Kraken perps. A missing required increment or multiplier stops planning.

### Live mode and credentials

To submit an order, add `--live` to the same `run` command after configuring credentials for the action venue. To send cancellations for a journal, use `ws-trigger-order-bot cancel --live --journal orders.jsonl`. Live cancellation intersects acknowledged journal IDs with the venue's current open orders and checks the account fingerprint before sending each request.

| Venue | Environment variables |
| --- | --- |
| Gate, Binance, Bybit, Coinbase, Kraken | `<EXCHANGE>_API_KEY`, `<EXCHANGE>_API_SECRET` |
| KuCoin, OKX, Bitget | Same pair plus `<EXCHANGE>_API_PASSPHRASE` |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET`, and `HTX_ACCOUNT_ID` for spot |
| Hyperliquid | `HYPERLIQUID_PRIVATE_KEY` |

Prefixes are uppercase CLI venue names, for example `GATE_API_KEY`. Use the credential type accepted by the selected SDK market. Coinbase Advanced Trade uses CDP credentials. Configure these variables in the process environment. Credential flags are rejected.

### Journal recovery

Keep each strategy's journal in a trusted local directory. `run` and `cancel` acquire an exclusive sibling `.lock` file. The bot syncs an intent before submission and syncs each acknowledgement and terminal record. A timeout can leave an unacknowledged intent even when the exchange accepted the order. The bot reserves its trigger budget and blocks further live submissions from that journal. Inspect the venue account and reconcile the intent before starting another run. A new journal starts a new budget.

`status` reports durable observations, including the trigger rule and tick for CLI executions. Market baselines restart with a new watcher. A resting acknowledgement can remain open in the journal until a live cancellation pass checks it. An accepted cancel that is still listed stays pending. Key rotation changes the account fingerprint and prevents cancellation using the replacement key.

After an unclean shutdown, confirm the prior writer has exited and inspect the journal and venue before removing a stale lock. A malformed record or incomplete final line blocks replay. Preserve the original journal when investigating an incomplete write.

## Library

```js
import { connectVenue, TriggerEvaluator, watch } from 'ws-trigger-order-bot'

const product = { exchange: 'binance', market: 'spot', symbol: 'BTC/USDT' }
const trigger = new TriggerEvaluator({
  type: 'pct-move', watches: [product], threshold: '25', direction: 'up'
})
const { venue } = connectVenue(product)
for await (const tick of watch([venue], { durationMs: 30000 })) {
  if (trigger.update(tick)) console.log(JSON.stringify(tick))
}
```

The ESM entry point also exports `SUPPORTED_EXCHANGES`, `normalizeMessage`, `planOrder`, `executeOrder`, `Journal`, `journalStatus` and `cancelOwned`, with TypeScript declarations. Call `executeOrder(journal, action, { key })` with a stable key for idempotent retry of a library intent. Library writes require `{ live: true }` and use the same environment credentials and journal guards as the CLI. Close the journal in a `finally` block after the operation settles.

## SDKs

| Venue | npm | GitHub |
| --- | --- | --- |
| Gate | [gateio-api](https://www.npmjs.com/package/gateio-api) | [sieblyio/gateio-api](https://github.com/sieblyio/gateio-api) |
| KuCoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [sieblyio/kucoin-api](https://github.com/sieblyio/kucoin-api) |
| Coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [sieblyio/coinbase-api](https://github.com/sieblyio/coinbase-api) |
| Hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [sieblyio/hyperliquid-api](https://github.com/sieblyio/hyperliquid-api) |
| Kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [sieblyio/kraken-api](https://github.com/sieblyio/kraken-api) |
| HTX | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [sieblyio/htx-api](https://github.com/sieblyio/htx-api) |
| Binance | [binance](https://www.npmjs.com/package/binance) | [sieblyio/binance](https://github.com/sieblyio/binance) |
| Bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [sieblyio/bybit-api](https://github.com/sieblyio/bybit-api) |
| OKX | [okx-api](https://www.npmjs.com/package/okx-api) | [sieblyio/okx-api](https://github.com/sieblyio/okx-api) |
| Bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [sieblyio/bitget-api](https://github.com/sieblyio/bitget-api) |

## Verification

```sh
npm ci
npm run typecheck
npm run build
npm test
npm run verify:package
```

The offline suite uses loopback HTTP and WebSocket servers with disposable test credentials. Package verification installs both the tarball and local git HEAD into temporary directories and runs their CLI and ESM entry points.

`npm run test:live` is a separate, opt-in check of public instrument rules and WebSocket ticks on all ten venues. It uses keyless clients. Regional restrictions and exchange availability can affect its results.


### Observed live keyless output

```sh
ws-trigger-order-bot watch --watch-exchange binance --market spot --symbol BTC/USDT --cycles 2 --duration-ms 10000
```

```jsonl
{"type":"tick","exchange":"binance","market":"spot","symbol":"BTC/USDT","at":1798165855157,"bid":"49529.7","ask":"49529.71"}
{"type":"tick","exchange":"binance","market":"spot","symbol":"BTC/USDT","at":1798165855159,"bid":"49529.7","ask":"49529.71"}
```

```sh
ws-trigger-order-bot plan --watch-exchange binance --symbol BTC/USDT \
  --trigger price-above --threshold 95000 --action-exchange gate --side buy --size 0.001 --tif IOC
```

```json
{"type":"plan","live":false,"plan":{"exchange":"gate","market":"spot","symbol":"BTC/USDT","side":"buy","size":"0.001","price":"49529.1","tif":"IOC","notional":"49.5291"}}
```

`npm run test:live` passed on all 10 venues (Gate, KuCoin, Coinbase, Hyperliquid, Kraken, HTX, Binance, Bybit, OKX, Bitget) with live keyless instrument rules and WebSocket ticks.

[MIT license](LICENSE)
