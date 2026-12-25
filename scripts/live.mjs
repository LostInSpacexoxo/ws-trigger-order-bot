// Explicitly opt-in. The SDK clients for these checks only receive public configuration.
import {
  SUPPORTED_EXCHANGES,
  connectVenue,
  watch,
  decimal,
} from '../dist/index.js'
for (const exchange of SUPPORTED_EXCHANGES) {
  const product = {
    exchange,
    market: exchange === 'hyperliquid' ? 'perp' : 'spot',
    symbol:
      exchange === 'hyperliquid'
        ? 'BTC/USDC'
        : ['coinbase', 'kraken'].includes(exchange)
          ? 'BTC/USD'
          : 'BTC/USDT',
  }
  const { venue } = connectVenue(product)
  try {
    const rules = await venue.rules()
    for (const n of [rules.tick, rules.lot, rules.multiplier]) decimal(n)
    decimal(rules.minSize, true)
    decimal(rules.minNotional, true)
    let observed = false
    for await (const tick of watch([venue], { durationMs: 30000 })) {
      if (Date.now() - tick.at > 10000) continue
      console.log(JSON.stringify({ product, rules, tick }))
      observed = true
      break
    }
    if (!observed) throw Error()
  } catch {
    console.error(exchange + ' public instrument/tick check failed')
    process.exitCode = 1
  }
}
