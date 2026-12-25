import test from 'node:test'
import assert from 'node:assert/strict'
import { connectVenue } from '../dist/venues/index.js'
import { planOrder } from '../dist/index.js'
import { server } from './loopback.mjs'

// Each rules request and each BBO comes through the corresponding SDK REST client.
const fixtures = {
  gate: {
    rules: {
      name: 'BTC_USDT',
      type: 'direct',
      order_price_round: '0.1',
      order_size_min: 1,
      quanto_multiplier: '0.01',
    },
    book: { bids: [{ p: '99' }], asks: [{ p: '100' }] },
    notional: '1',
  },
  kucoin: {
    rules: {
      code: '200000',
      data: { tickSize: 0.1, lotSize: 1, multiplier: 0.01 },
    },
    book: {
      code: '200000',
      data: { bestBidPrice: '99', bestAskPrice: '100', price: '100' },
    },
    notional: '1',
  },
  coinbase: {
    quote: 'USDC',
    rules: {
      instrument_name: 'BTC_USDC-PERPETUAL',
      is_active: true,
      instrument_type: 'linear',
      tick_size: 0.1,
      min_trade_amount: 0.01,
      contract_size: 0.01,
    },
    book: {
      instrument_name: 'BTC_USDC-PERPETUAL',
      best_bid_price: 99,
      best_ask_price: 100,
      last_price: 100,
    },
    notional: '1',
  },
  kraken: {
    quote: 'USD',
    rules: {
      result: 'success',
      instruments: [
        {
          symbol: 'PF_XBTUSD',
          tradeable: true,
          tickSize: 0.1,
          contractSize: 0.01,
          contractValueTradePrecision: 0,
        },
      ],
    },
    book: { result: 'success', ticker: { bid: 99, ask: 100, last: 100 } },
    notional: '1',
  },
  htx: {
    rules: { status: 'ok', data: [{ price_tick: 0.1, contract_size: 0.01 }] },
    book: { status: 'ok', tick: { bid: [99, 1], ask: [100, 1], close: 100 } },
    notional: '1',
  },
  binance: {
    rules: {
      symbols: [
        {
          symbol: 'BTCUSDT',
          status: 'TRADING',
          contractType: 'PERPETUAL',
          filters: [
            { filterType: 'PRICE_FILTER', tickSize: '0.1' },
            { filterType: 'LOT_SIZE', minQty: '0.01', stepSize: '0.01' },
            { filterType: 'MIN_NOTIONAL', notional: '1' },
          ],
        },
      ],
    },
    book: { symbol: 'BTCUSDT', bidPrice: '99', askPrice: '100' },
    notional: '100',
  },
  bybit: {
    rules: {
      retCode: 0,
      result: {
        list: [
          {
            symbol: 'BTCUSDT',
            contractType: 'LinearPerpetual',
            priceFilter: { tickSize: '0.1' },
            lotSizeFilter: {
              minOrderQty: '0.01',
              qtyStep: '0.01',
              minNotionalValue: '1',
            },
          },
        ],
      },
    },
    book: {
      retCode: 0,
      result: {
        list: [
          {
            symbol: 'BTCUSDT',
            bid1Price: '99',
            ask1Price: '100',
            lastPrice: '100',
          },
        ],
      },
    },
    notional: '100',
  },
  bitget: {
    rules: {
      code: '00000',
      data: [
        {
          symbol: 'BTCUSDT',
          pricePlace: '1',
          priceEndStep: '1',
          sizeMultiplier: '0.01',
          minTradeNum: '0.01',
          minTradeUSDT: '1',
        },
      ],
    },
    book: {
      code: '00000',
      data: [{ symbol: 'BTCUSDT', bidPr: '99', askPr: '100', lastPr: '100' }],
    },
    notional: '100',
  },
  okx: {
    rules: {
      code: '0',
      msg: '',
      data: [
        {
          instId: 'BTC-USDT-SWAP',
          ctType: 'linear',
          ctValCcy: 'BTC',
          tickSz: '0.1',
          lotSz: '1',
          minSz: '1',
          ctVal: '0.01',
        },
      ],
    },
    book: {
      code: '0',
      msg: '',
      data: [
        { instId: 'BTC-USDT-SWAP', bidPx: '99', askPx: '100', last: '100' },
      ],
    },
    notional: '1',
  },
  hyperliquid: {
    quote: 'USDC',
    rules: { universe: [{ name: 'BTC', szDecimals: 2 }] },
    book: { coin: 'BTC', levels: [[{ px: '99' }], [{ px: '100' }]] },
    notional: '100',
  },
}
for (const [exchange, f] of Object.entries(fixtures))
  test(exchange + ' perpetual public rules and executable units', async (t) => {
    let step = 0
    const p = { exchange, market: 'perp', symbol: 'BTC/' + (f.quote ?? 'USDT') }
    const origin = await server(t, (r) => {
      if (exchange === 'hyperliquid') {
        const result = {
          meta: f.rules,
          allPerpMetas: [f.rules],
          perpDexs: [null],
          spotMeta: { tokens: [], universe: [] },
          l2Book: { ...f.book, time: Date.now() },
        }
        return result[r.body.type]
      }
      const result = step++ ? structuredClone(f.book) : f.rules
      if (result !== f.rules && ['okx', 'bitget'].includes(exchange))
        result.data[0].ts = String(Date.now())
      if (exchange === 'coinbase')
        return {
          jsonrpc: '2.0',
          id: r.body.id,
          result: { ...result, timestamp: Date.now() },
        }
      return result
    })
    const { venue } = connectVenue(p, false, {}, origin)
    const rules = await venue.rules()
    const b = await venue.snapshot()
    assert.equal(
      planOrder({ ...p, side: 'buy', tif: 'IOC', size: '1' }, rules, b)
        .notional,
      f.notional,
    )
  })
