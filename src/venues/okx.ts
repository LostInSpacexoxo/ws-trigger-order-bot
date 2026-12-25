import { BotError } from '../errors.js'
import { RestClient } from 'okx-api'
import type { Product } from '../model.js'
import {
  completePage,
  native,
  orderId,
  rules,
  tick,
  NETWORK,
  requireSymbol,
  type Config,
  type Rest,
} from './common.js'
export function okx(p: Product, c: Config): Rest {
  const sdk = new RestClient(c, NETWORK),
    instId = native(p)
  const spot = p.market === 'spot'
  return {
    async rules() {
      const [i] = await sdk.getInstruments({
        instId,
        instType: spot ? 'SPOT' : 'SWAP',
      })
      requireSymbol(i.instId, instId)
      if (
        !spot &&
        (i.ctType !== 'linear' || i.ctValCcy !== p.symbol.split('/')[0])
      )
        throw new BotError('Unsupported contract denomination')
      return rules(i.tickSz, i.lotSz, i.minSz, 0, spot ? 1 : i.ctVal)
    },
    async snapshot() {
      const [b] = await sdk.getTicker({ instId })
      requireSymbol(b.instId, instId)
      return tick(p, b.bidPx, b.askPx, b.last, Number(b.ts))
    },
    async openOrders() {
      return completePage(
        await sdk.getOrderList({
          instId,
          instType: spot ? 'SPOT' : 'SWAP',
          limit: '100',
        }),
        100,
      ).map((x) => orderId(x.ordId))
    },
    async place(o) {
      const [r] = await sdk.submitOrder({
        instId,
        tdMode: spot ? 'cash' : 'cross',
        ordType: o.tif === 'IOC' ? 'ioc' : 'limit',
        side: o.side,
        px: o.price,
        sz: o.size,
      })
      if (r.sCode !== '0') throw new BotError('OKX rejected order')
      return { id: orderId(r.ordId) }
    },
    async cancel(id) {
      const [r] = await sdk.cancelOrder({ instId, ordId: id })
      if (r.sCode !== '0') throw new BotError('OKX rejected cancel')
    },
  }
}
