import { BotError } from '../errors.js'
import { SpotClient, DerivativesClient } from '@siebly/kraken-api'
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
export function kraken(p: Product, c: Config): Rest {
  const symbol = native(p),
    pair = p.symbol.replace('/', ''),
    spot = p.market === 'spot'
  const s = new SpotClient(c, NETWORK),
    f = new DerivativesClient(c, NETWORK)
  return {
    async rules() {
      if (spot) {
        const [i] = Object.values((await s.getAssetPairs({ pair })).result)
        return rules(
          i.tick_size ?? unit(i.pair_decimals),
          unit(i.lot_decimals),
          i.ordermin,
          i.costmin,
        )
      }
      const i = (await f.getInstruments()).instruments.find(
        (x) => x.symbol.toUpperCase() === symbol && x.tradeable,
      )
      if (!i || !i.contractSize)
        throw new BotError('Unsupported linear perpetual')
      const lot = unit(i.contractValueTradePrecision)
      return rules(i.tickSize, lot, lot, 0, i.contractSize)
    },
    async snapshot() {
      if (spot) {
        const [b] = Object.values((await s.getTicker({ pair })).result)
        return tick(p, b.b[0], b.a[0], b.c[0])
      }
      const { ticker: b } = await f.getTicker({ symbol })
      return tick(p, b.bid, b.ask, b.last)
    },
    async openOrders() {
      if (spot) return Object.keys((await s.getOpenOrders()).result.open)
      return (await f.getOpenOrders()).openOrders.map((o) =>
        orderId(o.order_id),
      )
    },
    async place(o) {
      if (spot) {
        const r = await s.submitOrder({
          pair,
          type: o.side,
          ordertype: 'limit',
          price: o.price,
          volume: o.size,
          timeinforce: o.tif,
        })
        return { id: orderId(r.result.txid?.[0]) }
      }
      const { sendStatus: r } = await f.submitOrder({
        symbol,
        side: o.side,
        orderType: o.tif === 'IOC' ? 'ioc' : 'lmt',
        size: exactNumber(o.size),
        limitPrice: exactNumber(o.price),
      })
      if (!['placed', 'partiallyFilled', 'filled'].includes(r.status))
        throw new BotError('Kraken rejected order')
      return { id: orderId(r.order_id), closed: r.status === 'filled' }
    },
    async cancel(id) {
      if (spot) await s.cancelOrder({ txid: id })
      else await f.cancelOrder({ order_id: id })
    },
  }
}
