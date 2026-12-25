import { BotError } from './errors.js'
import { WebsocketClient as Binance } from 'binance'
import { WebsocketClient as Gate } from 'gateio-api'
import { WebsocketClient as Kucoin } from 'kucoin-api'
import { WebsocketClient as Coinbase } from 'coinbase-api'
import { WebsocketClient as Kraken } from '@siebly/kraken-api'
import { WebsocketClient as Htx } from '@siebly/htx-api'
import { WebsocketClient as Hyperliquid } from '@siebly/hyperliquid-api'
import { WebsocketClient as Bybit } from 'bybit-api'
import { WebsocketClient as Okx } from 'okx-api'
import { WebsocketClientV2 as Bitget } from 'bitget-api'
import type { Product, Tick } from './model.js'
import { native, tick } from './venues/common.js'

// SDK message events carry heterogeneous exchange wire objects.
type Message = Record<string, any>
export function normalizeMessage(
  p: Product,
  message: unknown,
  symbol = native(p),
): Tick[] {
  if (!message || typeof message !== 'object') return []
  const m = message as Message,
    d = m.data
  const out: Tick[] = []
  function add(
    id: unknown,
    b: unknown,
    a: unknown,
    last?: unknown,
    stamp?: unknown,
  ) {
    if (id !== symbol || (b == null && a == null && last == null)) return
    const at =
      stamp == null
        ? Date.now()
        : typeof stamp === 'string' && stamp.includes('T')
          ? Date.parse(stamp)
          : Number(stamp)
    out.push(tick(p, b, a, last, at))
  }
  switch (p.exchange) {
    case 'binance':
      if (m.e === 'trade' || m.e === 'aggTrade') add(m.s, null, null, m.p, m.T)
      else if (m.b && m.a) add(m.s, m.b, m.a, undefined, m.E)
      break
    case 'gate':
      for (const x of [].concat(m.result ?? []) as Message[])
        add(
          x.currency_pair ?? x.contract,
          x.highest_bid,
          x.lowest_ask,
          x.last,
          m.time_ms,
        )
      break
    case 'kucoin':
      if (d)
        add(
          m.topic?.split(':')[1],
          d.bestBid ?? d.bestBidPrice,
          d.bestAsk ?? d.bestAskPrice,
          d.price,
          d.time,
        )
      break
    case 'coinbase':
      if (m.params?.data) {
        const x = m.params.data
        add(
          x.instrument_name,
          x.best_bid_price,
          x.best_ask_price,
          x.last_price,
          x.timestamp,
        )
      }
      for (const event of m.events ?? [])
        for (const x of event.tickers ?? [])
          add(x.product_id, x.best_bid, x.best_ask, x.price, m.timestamp)
      break
    case 'kraken':
      if (m.channel === 'ticker')
        for (const x of d ?? []) add(x.symbol, x.bid, x.ask, x.last)
      else if (m.feed === 'ticker')
        add(m.product_id, m.bid, m.ask, m.last, m.time)
      break
    case 'hyperliquid':
      if (m.channel === 'bbo')
        add(d.coin, d.bbo[0]?.px, d.bbo[1]?.px, undefined, d.time)
      if (m.channel === 'trades')
        for (const x of d ?? []) add(x.coin, null, null, x.px, x.time)
      break
    case 'htx':
      if (m.tick) {
        const first = (v: unknown) => (Array.isArray(v) ? v[0] : v)
        add(
          m.ch?.split('.')[1],
          first(m.tick.bid),
          first(m.tick.ask),
          m.tick.close,
          m.ts,
        )
      }
      break
    case 'bybit':
      if (m.topic?.startsWith('orderbook.'))
        add(d.s, d.b?.[0]?.[0], d.a?.[0]?.[0], undefined, m.ts)
      if (m.topic?.startsWith('publicTrade.'))
        for (const x of d ?? []) add(x.s, null, null, x.p, x.T)
      break
    case 'okx':
      for (const x of d ?? []) add(x.instId, x.bidPx, x.askPx, x.last, x.ts)
      break
    case 'bitget':
      for (const x of d ?? [])
        add(x.instId ?? m.arg?.instId, x.bidPr, x.askPr, x.lastPr, x.ts)
  }
  return out
}
type Socket = {
  on(event: string, listener: (value: unknown) => void): unknown
} & ({ closeAll(): void } | { close(): void })
export function subscribeSdk(
  p: Product,
  symbol: string,
  wsUrl: string | undefined,
  onTick: (t: Tick) => void,
  onError: (e: Error) => void,
) {
  const options = wsUrl ? { wsUrl } : {}
  const logger = { trace() {}, info() {}, error() {}, warn() {}, debug() {} }
  const spot = p.market === 'spot'
  function start(ws: Socket, event: string, sub: () => unknown) {
    let closed = false
    const fail = () => {
      if (!closed) onError(new BotError('WebSocket subscription failed'))
    }
    ws.on(event, (message) => {
      if (!closed) {
        try {
          normalizeMessage(p, message, symbol).forEach(onTick)
        } catch {
          fail()
        }
      }
    })
    // SDK handles transport errors and reconnects. A rejected subscription is terminal.
    ws.on('error', () => {})
    const pending = sub()
    Promise.all(Array.isArray(pending) ? pending : [pending]).catch(fail)
    return () => {
      closed = true
      if ('closeAll' in ws) ws.closeAll()
      else ws.close()
    }
  }
  switch (p.exchange) {
    case 'binance': {
      const binanceOptions =
        wsUrl || !spot
          ? options
          : { wsUrl: 'wss://data-stream.binance.vision' }
      const ws = new Binance(binanceOptions, logger),
        market = spot ? 'spot' : 'usdm'
      return start(ws, 'message', () => [
        ws.subscribeSymbolBookTicker(symbol, market),
        ws.subscribeAggregateTrades(symbol, market),
      ])
    }
    case 'bybit': {
      const ws = new Bybit(options, logger)
      return start(ws, 'update', () =>
        ws.subscribeV5(
          ['orderbook.1.' + symbol, 'publicTrade.' + symbol],
          spot ? 'spot' : 'linear',
        ),
      )
    }
    case 'gate': {
      const ws = new Gate(options, logger)
      return start(ws, 'update', () =>
        ws.subscribe(
          {
            topic: (spot ? 'spot' : 'futures') + '.tickers',
            payload: [symbol],
          },
          spot ? 'spotV4' : 'perpFuturesUSDTV4',
        ),
      )
    }
    case 'kucoin': {
      const ws = new Kucoin(options, logger)
      return start(ws, 'update', () =>
        ws.subscribe(
          (spot ? '/market/ticker:' : '/contractMarket/ticker:') + symbol,
          spot ? 'spotPublicV1' : 'futuresPublicV1',
        ),
      )
    }
    case 'coinbase': {
      const ws = new Coinbase(options, logger)
      return start(ws, 'update', () =>
        spot
          ? ws.subscribe(
              { topic: 'ticker', payload: { product_ids: [symbol] } },
              'advTradeMarketData',
            )
          : ws.subscribe(
              'ticker.' + symbol + '.100ms',
              'advTradeGlobalMarketData',
            ),
      )
    }
    case 'kraken': {
      const ws = new Kraken(options, logger)
      return start(ws, 'message', () =>
        ws.subscribe(
          {
            topic: 'ticker',
            payload: spot
              ? { symbol: [symbol], event_trigger: 'bbo' }
              : { product_ids: [symbol] },
          },
          spot ? 'spotPublicV2' : 'derivativesPublicV1',
        ),
      )
    }
    case 'htx': {
      const ws = new Htx(options, logger)
      return start(ws, 'message', () =>
        ws.subscribe(
          spot
            ? 'market.' + symbol + '.ticker'
            : ['market.' + symbol + '.bbo', 'market.' + symbol + '.detail'],
          spot ? 'spotPublic' : 'linearSwapPublic',
        ),
      )
    }
    case 'hyperliquid': {
      const ws = new Hyperliquid(options, logger)
      return start(ws, 'message', () =>
        ws.subscribe([
          { type: 'bbo', coin: symbol },
          { type: 'trades', coin: symbol },
        ]),
      )
    }
    case 'okx': {
      const ws = new Okx(options, logger)
      return start(ws, 'update', () =>
        ws.subscribe({ channel: 'tickers', instId: symbol }),
      )
    }
    case 'bitget': {
      const ws = new Bitget(options, logger)
      return start(ws, 'update', () =>
        ws.subscribeTopic(spot ? 'SPOT' : 'USDT-FUTURES', 'ticker', symbol),
      )
    }
  }
}
