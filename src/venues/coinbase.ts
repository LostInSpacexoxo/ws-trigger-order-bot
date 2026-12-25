import { BotError } from '../errors.js'
import {
  CBAdvancedTradeClient,
  CBAdvancedTradeGlobalClient,
} from 'coinbase-api'
import { decimal, type Product } from '../model.js'
import {
  native,
  orderId,
  exactNumber,
  rules,
  tick,
  value,
  NETWORK,
  requireSymbol,
  type Config,
  type Rest,
} from './common.js'
export function coinbase(p: Product, c: Config): Rest {
  const sdk = new CBAdvancedTradeClient(c, NETWORK),
    product_id = native(p)
  if (p.market === 'perp') {
    if (!p.symbol.endsWith('/USDC'))
      throw new BotError('Coinbase linear perpetual requires USDC')
    const global = new CBAdvancedTradeGlobalClient(c, NETWORK)
    const instrument_name = product_id
    return {
      async rules() {
        const i = await global.getInstrument({ instrument_name })
        requireSymbol(i.instrument_name, instrument_name)
        if (!i.is_active || (i.instrument_type ?? i.future_type) !== 'linear')
          throw new BotError('Inactive or inverse perpetual')
        const steps = i.tick_size_steps ? [i.tick_size_steps].flat() : []
        const minContracts = decimal(i.min_trade_amount)
          .div(decimal(i.contract_size))
          .ceil()
          .toFixed()
        return {
          ...rules(i.tick_size, 1, minContracts, 0, i.contract_size),
          tickSteps: steps.map((s) => ({
            from: value(s.above_price),
            tick: value(s.tick_size),
          })),
        }
      },
      async snapshot() {
        const b = await global.getTicker({ instrument_name })
        requireSymbol(b.instrument_name, instrument_name)
        return tick(
          p,
          b.best_bid_price,
          b.best_ask_price,
          b.last_price,
          b.timestamp,
        )
      },
      async openOrders() {
        return (
          await global.getOpenOrdersByInstrument({ instrument_name })
        ).map((o) => orderId(o.order_id))
      },
      async place(o) {
        const params = {
          instrument_name,
          type: 'limit' as const,
          price: exactNumber(o.price),
          contracts: exactNumber(o.size),
          time_in_force:
            o.tif === 'IOC'
              ? ('immediate_or_cancel' as const)
              : ('good_til_cancelled' as const),
        }
        const r =
          o.side === 'buy'
            ? await global.submitBuy(params)
            : await global.submitSell(params)
        return {
          id: orderId(r.order.order_id),
          closed: ['filled', 'cancelled'].includes(r.order.order_state),
        }
      },
      async cancel(id) {
        await global.cancelOrder({ order_id: id })
      },
    }
  }
  return {
    async rules() {
      const i = await sdk.getPublicProduct({ product_id })
      if (i.product_id !== product_id || i.trading_disabled)
        throw new BotError('Inactive product')
      return rules(
        i.price_increment || i.quote_increment,
        i.base_increment,
        i.base_min_size,
        i.quote_min_size,
      )
    },
    async snapshot() {
      const { pricebook: b } = await sdk.getPublicProductBook({
        product_id,
        limit: 1,
      })
      requireSymbol(b.product_id, product_id)
      return tick(
        p,
        b.bids[0]?.price,
        b.asks[0]?.price,
        undefined,
        Date.parse(b.time),
      )
    },
    async openOrders() {
      const r = await sdk.getOrders({
        product_ids: [product_id],
        order_status: ['OPEN'],
      })
      if (r.has_next) throw new BotError('Open order result truncated')
      return r.orders.map((o) => orderId(o.order_id))
    },
    async place(o) {
      const limit = { base_size: o.size, limit_price: o.price }
      const r = await sdk.submitOrder({
        product_id,
        client_order_id: sdk.generateNewOrderId(),
        side: o.side === 'buy' ? 'BUY' : 'SELL',
        order_configuration:
          o.tif === 'IOC'
            ? { sor_limit_ioc: limit }
            : { limit_limit_gtc: limit },
      })
      if (!r.success) throw new BotError('Coinbase rejected order')
      return { id: orderId(r.success_response?.order_id) }
    },
    async cancel(id) {
      const r = await sdk.cancelOrders({ order_ids: [id] })
      if (!r.results[0]?.success) throw new BotError('Coinbase rejected cancel')
    },
  }
}
