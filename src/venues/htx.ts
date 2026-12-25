import { BotError } from '../errors.js'
import { SpotClient, FuturesClient } from '@siebly/htx-api'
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
  type Config,
  type Rest,
} from './common.js'
export function htx(p: Product, c: Config): Rest {
  const symbol = native(p),
    spot = p.market === 'spot'
  const s = new SpotClient(c, NETWORK),
    f = new FuturesClient(c, NETWORK)
  return {
    async rules() {
      if (spot) {
        const i = (
          await s.getMarketSymbolsSettings({ symbols: symbol })
        ).data.find((x) => x.symbol === symbol)
        if (!i) throw new BotError('Unknown instrument')
        return rules(
          unit(i.pp),
          unit(i.ap),
          i.lominoa ?? i.minoa ?? unit(i.ap),
          i.minov,
        )
      }
      const [i] = (await f.getLinearSwapContractInfo({ contract_code: symbol }))
        .data
      return rules(i.price_tick, 1, 1, 0, i.contract_size)
    },
    async snapshot() {
      const b = spot
        ? (await s.getTicker({ symbol })).tick
        : (await f.getLinearSwapTicker({ contract_code: symbol })).tick
      return tick(p, b.bid[0], b.ask[0], b.close)
    },
    async openOrders() {
      if (spot)
        return completePage(
          (
            await s.getOpenOrders({
              symbol,
              'account-id': c.accountId,
              size: 100,
            })
          ).data,
          100,
        ).map((o) => orderId(o.id))
      const page = (
        await f.getLinearSwapCrossOpenOrders({ contract_code: symbol })
      ).data
      if (page.total_page > 1) throw new BotError('Open order result truncated')
      return page.orders.map((o) => orderId(o.order_id_str))
    },
    async place(o) {
      if (spot) {
        if (!c.accountId) throw new BotError('HTX_ACCOUNT_ID required')
        const r = await s.submitOrder({
          symbol,
          'account-id': c.accountId,
          type: o.tif === 'IOC' ? `${o.side}-ioc` : `${o.side}-limit`,
          price: o.price,
          amount: o.size,
        })
        return { id: orderId(r.data) }
      }
      const r = await f.submitLinearSwapCrossOrder({
        contract_code: symbol,
        direction: o.side,
        offset: 'open',
        volume: exactNumber(o.size),
        price: o.price,
        lever_rate: 1,
        order_price_type: o.tif === 'IOC' ? 'ioc' : 'limit',
      })
      return { id: orderId(r.data.order_id_str) }
    },
    async cancel(id) {
      if (spot) await s.cancelOrderById({ orderId: id, symbol })
      else
        await f.cancelLinearSwapCrossOrder({
          contract_code: symbol,
          order_id: id,
        })
    },
  }
}
