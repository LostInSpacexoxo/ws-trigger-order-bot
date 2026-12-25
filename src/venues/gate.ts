import { BotError } from '../errors.js'
import { RestClient } from 'gateio-api'
import type { Product } from '../model.js'
import {
  completePage,
  native,
  orderId,
  rules,
  tick,
  unit,
  exactNumber,
  NETWORK,
  requireSymbol,
  type Config,
  type Rest,
} from './common.js'
export function gate(p: Product, c: Config): Rest {
  const sdk = new RestClient(c, NETWORK),
    pair = native(p),
    spot = p.market === 'spot'
  const f = { settle: 'usdt' as const, contract: pair }
  if (!spot && !p.symbol.endsWith('/USDT'))
    throw new BotError('Gate perp requires USDT')
  return {
    async rules() {
      if (spot) {
        const i = await sdk.getSpotCurrencyPair({ currency_pair: pair })
        requireSymbol(i.id, pair)
        return rules(
          unit(i.precision),
          unit(i.amount_precision),
          i.min_base_amount,
          i.min_quote_amount,
        )
      }
      const i = await sdk.getFuturesContract(f)
      requireSymbol(i.name, pair)
      if (i.type !== 'direct') throw new BotError('Expected a linear contract')
      return rules(
        i.order_price_round,
        1,
        i.order_size_min,
        0,
        i.quanto_multiplier,
      )
    },
    async snapshot() {
      if (spot) {
        const [b] = await sdk.getSpotTicker({ currency_pair: pair })
        requireSymbol(b.currency_pair, pair)
        return tick(p, b.highest_bid, b.lowest_ask, b.last)
      }
      const b = await sdk.getFuturesOrderBook({ ...f, limit: 1 })
      return tick(p, b.bids?.[0]?.p, b.asks?.[0]?.p)
    },
    async openOrders() {
      if (spot)
        return completePage(
          await sdk.getSpotOrders({
            currency_pair: pair,
            status: 'open',
            account: 'spot',
            limit: 100,
          }),
          100,
        ).map((o) => orderId(o.id))
      return completePage(
        await sdk.getFuturesOrders({ ...f, status: 'open', limit: 100 }),
        100,
      ).map((o) => orderId(o.id))
    },
    async place(o) {
      const tif = o.tif === 'IOC' ? 'ioc' : 'gtc'
      if (spot) {
        const r = await sdk.submitSpotOrder({
          currency_pair: pair,
          side: o.side,
          type: 'limit',
          account: 'spot',
          amount: o.size,
          price: o.price,
          time_in_force: tif,
        })
        return {
          id: orderId(r.id),
          closed: r.status === 'closed' || r.status === 'cancelled',
        }
      }
      const r = await sdk.submitFuturesOrder({
        ...f,
        price: o.price,
        size: exactNumber(o.size) * (o.side === 'buy' ? 1 : -1),
        tif,
      })
      return { id: orderId(r.id), closed: r.status === 'finished' }
    },
    async cancel(id) {
      if (spot)
        await sdk.cancelSpotOrder({
          currency_pair: pair,
          order_id: id,
          account: 'spot',
        })
      else await sdk.cancelFuturesOrder({ ...f, order_id: id })
    },
  }
}
