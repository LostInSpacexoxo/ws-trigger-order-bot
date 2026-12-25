import { BotError } from '../errors.js'
import { CBAdvancedTradeClient } from 'coinbase-api'
import type { Product } from '../model.js'
import { native, orderId, rules, tick, type Config, type Rest } from './common.js'
export function coinbase(p:Product,c:Config):Rest {
  const sdk = new CBAdvancedTradeClient(c), product_id = native(p)
  if (p.market === 'perp' && !p.symbol.endsWith('/USDC')) throw new BotError('Coinbase INTX requires USDC')
  return {
    async rules() {
      const i = await sdk.getPublicProduct({product_id})
      if (i.product_id !== product_id || i.trading_disabled) throw new BotError('Inactive product')
      return rules(i.price_increment || i.quote_increment,i.base_increment,i.base_min_size,i.quote_min_size,p.market === 'spot' ? 1 : i.future_product_details?.contract_size)
    },
    async snapshot() {
      const {pricebook:b} = await sdk.getPublicProductBook({product_id,limit:1})
      return tick(p,b.bids[0]?.price,b.asks[0]?.price,undefined,Date.parse(b.time))
    },
    async openOrders() {
      const r = await sdk.getOrders({product_ids:[product_id],order_status:['OPEN']})
      if (r.has_next) throw new BotError('Open order result truncated')
      return r.orders.map(o => orderId(o.order_id))
    },
    async place(o) {
      const limit = {base_size:o.size,limit_price:o.price}
      const r = await sdk.submitOrder({product_id,client_order_id:sdk.generateNewOrderId(),side:o.side === 'buy' ? 'BUY' : 'SELL',order_configuration:o.tif === 'IOC' ? {sor_limit_ioc:limit} : {limit_limit_gtc:limit}})
      if (!r.success) throw new BotError('Coinbase rejected order')
      return {id:orderId(r.success_response?.order_id)}
    },
    async cancel(id) {
      const r = await sdk.cancelOrders({order_ids:[id]})
      if (!r.results[0]?.success) throw new BotError('Coinbase rejected cancel')
    }
  }
}
