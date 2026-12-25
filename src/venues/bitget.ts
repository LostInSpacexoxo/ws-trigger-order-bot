import { BotError } from '../errors.js'
import { RestClientV2 } from 'bitget-api'
import { D, type Product } from '../model.js'
import {
  completePage,
  native,
  orderId,
  rules,
  tick,
  unit,
  NETWORK,
  requireSymbol,
  type Config,
  type Rest,
} from './common.js'
export function bitget(p: Product, c: Config): Rest {
  const sdk = new RestClientV2(c, NETWORK),
    symbol = native(p),
    spot = p.market === 'spot'
  const productType = 'USDT-FUTURES',
    marginCoin = 'USDT'
  if (!spot && !p.symbol.endsWith('/USDT'))
    throw new BotError('Bitget perp requires USDT')
  return {
    async rules() {
      if (spot) {
        const [i] = (await sdk.getSpotSymbolInfo({ symbol })).data
        requireSymbol(i.symbol, symbol)
        return rules(
          unit(i.pricePrecision),
          unit(i.quantityPrecision),
          i.minTradeAmount,
          i.minTradeUSDT,
        )
      }
      const [i] = (await sdk.getFuturesContractConfig({ productType, symbol }))
        .data
      requireSymbol(i.symbol, symbol)
      return rules(
        new D(unit(i.pricePlace)).times(i.priceEndStep).toFixed(),
        i.sizeMultiplier,
        i.minTradeNum,
        i.minTradeUSDT,
      )
    },
    async snapshot() {
      const [b] = (
        spot
          ? await sdk.getSpotTicker({ symbol })
          : await sdk.getFuturesTicker({ symbol, productType })
      ).data
      requireSymbol(b.symbol, symbol)
      return tick(p, b.bidPr, b.askPr, b.lastPr, Number(b.ts))
    },
    async openOrders() {
      if (spot)
        return completePage(
          (await sdk.getSpotOpenOrders({ symbol, limit: '100' })).data,
          100,
        ).map((o) => orderId(o.orderId))
      const pages = await Promise.all(
        (['live', 'partially_filled'] as const).map(async (status) => {
          const page = await sdk.getFuturesOpenOrders({
            symbol,
            productType,
            status,
            limit: '100',
          })
          return completePage(page.data.entrustedList ?? [], 100).map((o) =>
            orderId(o.orderId),
          )
        }),
      )
      return [...new Set(pages.flat())]
    },
    async place(o) {
      const args = {
        symbol,
        side: o.side,
        price: o.price,
        size: o.size,
        orderType: 'limit' as const,
        force: o.tif === 'IOC' ? ('ioc' as const) : ('gtc' as const),
      }
      const r = spot
        ? await sdk.spotSubmitOrder(args)
        : await sdk.futuresSubmitOrder({
            ...args,
            productType,
            marginCoin,
            marginMode: 'crossed',
          })
      return { id: orderId(r.data.orderId) }
    },
    async cancel(id) {
      if (spot) await sdk.spotCancelOrder({ symbol, orderId: id })
      else
        await sdk.futuresCancelOrder({
          symbol,
          productType,
          marginCoin,
          orderId: id,
        })
    },
  }
}
