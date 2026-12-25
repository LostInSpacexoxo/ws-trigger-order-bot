import { BotError } from '../errors.js'
import { RestClientV5 } from 'bybit-api'
import type { Product } from '../model.js'
import {
  native,
  orderId,
  rules,
  tick,
  NETWORK,
  requireSymbol,
  type Config,
  type Rest,
} from './common.js'
export function bybit(p: Product, c: Config): Rest {
  const sdk = new RestClientV5(
    {
      key: c.apiKey,
      secret: c.apiSecret,
      ...(c.baseUrl && { baseUrl: c.baseUrl }),
    },
    NETWORK,
  )
  const symbol = native(p),
    category = p.market === 'spot' ? 'spot' : 'linear'
  function ok<T>(r: { retCode: number; result: T }) {
    if (r.retCode !== 0) throw new BotError('Bybit rejected request')
    return r.result
  }
  return {
    async rules() {
      if (category === 'spot') {
        const [i] = ok(await sdk.getInstrumentsInfo({ category, symbol })).list
        requireSymbol(i.symbol, symbol)
        return rules(
          i.priceFilter.tickSize,
          i.lotSizeFilter.basePrecision,
          i.lotSizeFilter.minOrderQty,
          i.lotSizeFilter.minOrderAmt,
        )
      }
      const [i] = ok(await sdk.getInstrumentsInfo({ category, symbol })).list
      requireSymbol(i.symbol, symbol)
      if (i.contractType !== 'LinearPerpetual')
        throw new BotError('Expected linear perpetual')
      return rules(
        i.priceFilter.tickSize,
        i.lotSizeFilter.qtyStep,
        i.lotSizeFilter.minOrderQty,
        i.lotSizeFilter.minNotionalValue,
      )
    },
    async snapshot() {
      const [b] =
        category === 'spot'
          ? ok(await sdk.getTickers({ category, symbol })).list
          : ok(await sdk.getTickers({ category, symbol })).list
      requireSymbol(b.symbol, symbol)
      return tick(p, b.bid1Price, b.ask1Price, b.lastPrice)
    },
    async openOrders() {
      const page = ok(
        await sdk.getActiveOrders({ category, symbol, openOnly: 0, limit: 50 }),
      )
      if (page.nextPageCursor) throw new BotError('Open order result truncated')
      return page.list.map((x) => orderId(x.orderId))
    },
    async place(o) {
      const r = ok(
        await sdk.submitOrder({
          category,
          symbol,
          orderType: 'Limit',
          side: o.side === 'buy' ? 'Buy' : 'Sell',
          qty: o.size,
          price: o.price,
          timeInForce: o.tif,
        }),
      )
      return { id: orderId(r.orderId) }
    },
    async cancel(id) {
      ok(await sdk.cancelOrder({ category, symbol, orderId: id }))
    },
  }
}
