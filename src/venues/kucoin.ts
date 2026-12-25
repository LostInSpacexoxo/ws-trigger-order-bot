import { BotError } from '../errors.js'
import { SpotClient, FuturesClient } from 'kucoin-api'
import type { Product } from '../model.js'
import {
  native,
  orderId,
  rules,
  tick,
  exactNumber,
  NETWORK,
  type Config,
  type Rest,
} from './common.js'
export function kucoin(p: Product, c: Config): Rest {
  const symbol = native(p),
    spot = p.market === 'spot'
  const s = new SpotClient(c, NETWORK),
    f = new FuturesClient(c, NETWORK)
  return {
    async rules() {
      if (spot) {
        const i = (await s.getSymbol({ symbol })).data
        return rules(
          i.priceIncrement,
          i.baseIncrement,
          i.baseMinSize,
          i.minFunds,
        )
      }
      const i = (await f.getSymbol({ symbol })).data
      if (i.isInverse || i.expireDate)
        throw new BotError('Expected linear perpetual')
      return rules(i.tickSize, i.lotSize, i.lotSize, 0, i.multiplier)
    },
    async snapshot() {
      if (spot) {
        const b = (await s.getTicker({ symbol })).data
        return tick(p, b.bestBid, b.bestAsk, b.price)
      }
      const b = (await f.getTicker({ symbol })).data
      return tick(p, b.bestBidPrice, b.bestAskPrice, b.price)
    },
    async openOrders() {
      const rows = spot
        ? (await s.getHFActiveOrders({ symbol })).data
        : (
            await Promise.all(
              (['buy', 'sell'] as const).map(async (side) => {
                const page = (
                  await f.getOrders({
                    symbol,
                    status: 'active',
                    side,
                    type: 'limit',
                  })
                ).data
                if (page.totalPage > 1)
                  throw new BotError('Open order result truncated')
                return page.items
              }),
            )
          ).flat()
      return rows.map((o) => orderId(o.id))
    },
    async place(o) {
      const args = {
        symbol,
        type: 'limit' as const,
        side: o.side,
        timeInForce: o.tif,
        price: o.price,
        clientOid: (spot ? s : f).generateNewOrderID(),
      }
      const r = spot
        ? await s.submitHFOrder({ ...args, size: o.size })
        : await f.submitOrder({
            ...args,
            size: exactNumber(o.size),
            leverage: 1,
          })
      return { id: orderId(r.data.orderId) }
    },
    async cancel(id) {
      if (spot) await s.cancelHFOrder({ orderId: id, symbol })
      else await f.cancelOrderById({ orderId: id })
    },
  }
}
