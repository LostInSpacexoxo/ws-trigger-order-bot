import { BotError } from '../errors.js'
import { MainClient, USDMClient } from 'binance'
import type { Product } from '../model.js'
import {
  native,
  exactNumber,
  orderId,
  rules,
  tick,
  NETWORK,
  type Config,
  type Rest,
} from './common.js'

export function binance(p: Product, c: Config): Rest {
  const symbol = native(p)
  const spot = p.market === 'spot'
  const options = {
    ...(c.baseUrl && { baseUrl: c.baseUrl }),
    api_key: c.apiKey,
    api_secret: c.apiSecret,
    disableTimeSync: true,
  }
  const main = new MainClient(options, NETWORK),
    futures = new USDMClient(options, NETWORK)
  return {
    async rules() {
      const info = spot
        ? await main.getExchangeInfo({ symbol })
        : await futures.getExchangeInfo()
      const i = info.symbols.find(
        (s) => s.symbol === symbol && s.status === 'TRADING',
      )
      if (!i || ('contractType' in i && i.contractType !== 'PERPETUAL'))
        throw new BotError('Inactive instrument')
      const filters: Record<
        string,
        Record<string, unknown>
      > = Object.fromEntries(i.filters.map((f) => [f.filterType, { ...f }]))
      const min = filters.NOTIONAL ?? filters.MIN_NOTIONAL
      return rules(
        filters.PRICE_FILTER.tickSize,
        filters.LOT_SIZE.stepSize,
        filters.LOT_SIZE.minQty,
        min?.minNotional ?? min?.notional,
      )
    },
    async snapshot() {
      const b = await (spot ? main : futures).getSymbolOrderBookTicker({
        symbol,
      })
      if (Array.isArray(b) || b.symbol !== symbol)
        throw new BotError('Unexpected quote')
      return tick(p, b.bidPrice, b.askPrice)
    },
    async openOrders() {
      const rows = spot
        ? await main.getOpenOrders({ symbol })
        : await futures.getAllOpenOrders({ symbol })
      return rows.map((x) => orderId(x.orderId))
    },
    async place(o) {
      const args = {
        symbol,
        side: o.side === 'buy' ? ('BUY' as const) : ('SELL' as const),
        type: 'LIMIT' as const,
        timeInForce: o.tif,
        quantity: o.size,
        price: o.price,
      }
      const r = spot
        ? await main.submitNewOrder(args)
        : await futures.submitNewOrder({
            ...args,
            quantity: exactNumber(o.size),
            price: exactNumber(o.price),
          })
      return {
        id: orderId(r.orderId),
        closed:
          'status' in r &&
          ['FILLED', 'EXPIRED', 'CANCELED'].includes(String(r.status)),
      }
    },
    async cancel(id) {
      await (spot ? main : futures).cancelOrder({
        symbol,
        orderId: exactNumber(id),
      })
    },
  }
}
