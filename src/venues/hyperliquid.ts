import { BotError } from '../errors.js'
import { RestClient } from '@siebly/hyperliquid-api'
import type { Product } from '../model.js'
import {
  native,
  orderId,
  rules,
  tick,
  unit,
  exactNumber,
  NETWORK,
  type Config,
  type Rest,
} from './common.js'
export function hyperliquid(
  p: Product,
  c: Config,
): Rest & { streamSymbol(): Promise<string> } {
  const sdk = new RestClient(c, NETWORK),
    spot = p.market === 'spot'
  if (!spot && !p.symbol.endsWith('/USDC'))
    throw new BotError('Hyperliquid linear perp requires USDC')
  async function asset() {
    if (!spot) {
      const i = (await sdk.getPerpMetadata()).universe.find(
        (x) => x.name === native(p) && !x.isDelisted,
      )
      if (!i) throw new BotError('Unknown perpetual')
      return { name: i.name, decimals: i.szDecimals }
    }
    const meta = await sdk.getSpotMetadata()
    const [base, quote] = p.symbol
      .split('/')
      .map((name) => meta.tokens.find((t) => t.name === name))
    const pair = meta.universe.find(
      (i) => i.tokens[0] === base?.index && i.tokens[1] === quote?.index,
    )
    if (!pair || !base) throw new BotError('Unknown spot pair')
    return { name: pair.name, decimals: base.szDecimals }
  }
  async function coin() {
    return spot ? (await asset()).name : native(p)
  }
  return {
    streamSymbol: coin,
    async rules() {
      const { decimals } = await asset(),
        lot = unit(decimals)
      return {
        ...rules(unit(Math.max(0, (spot ? 8 : 6) - decimals)), lot, lot, 10),
        significantFigures: 5,
      }
    },
    async snapshot() {
      const b = await sdk.getOrderBook({ coin: await coin() })
      return tick(p, b.levels[0][0]?.px, b.levels[1][0]?.px, undefined, b.time)
    },
    async openOrders() {
      return (await sdk.getOpenOrders()).map((o) => orderId(o.oid))
    },
    async place(o) {
      const r = await sdk.submitLimitOrder({
        symbol: await coin(),
        side: o.side,
        price: o.price,
        size: o.size,
        timeInForce: o.tif,
      })
      if (r.status !== 'ok') throw new BotError('Hyperliquid rejected order')
      const a = r.response.data.statuses[0]
      if ('error' in a) throw new BotError('Hyperliquid rejected order')
      return {
        id: orderId('filled' in a ? a.filled.oid : a.resting.oid),
        closed: 'filled' in a,
      }
    },
    async cancel(id) {
      const r = await sdk.cancelOrders({
        cancels: [{ a: await coin(), o: exactNumber(id) }],
      })
      if (r.status !== 'ok' || r.response.data.statuses[0] !== 'success')
        throw new BotError('Hyperliquid rejected cancel')
    },
  }
}
