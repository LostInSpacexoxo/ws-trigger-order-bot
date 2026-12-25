import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { connectVenue } from '../dist/venues/index.js'
import { SUPPORTED_EXCHANGES, watch } from '../dist/index.js'
import { server } from './loopback.mjs'

const fixtures = {
  gate: {
    reply: { id: '17' },
    message: {
      channel: 'spot.tickers',
      event: 'update',
      result: {
        currency_pair: 'BTC_USDT',
        highest_bid: '99',
        lowest_ask: '100',
      },
    },
    broker: (r) => assert.equal(r.headers['x-gate-channel-id'], 'gateapinode'),
  },
  kucoin: {
    reply: { code: '200000', data: { orderId: '17' } },
    message: {
      type: 'message',
      topic: '/market/ticker:BTC-USDT',
      subject: 'trade.ticker',
      data: { bestBid: '99', bestAsk: '100' },
    },
    broker: (r) => {
      assert.equal(r.headers['kc-api-partner'], 'NODESDK')
      assert.ok(r.headers['kc-api-partner-sign'])
    },
  },
  coinbase: {
    reply: { success: true, success_response: { order_id: '17' } },
    message: {
      channel: 'ticker',
      events: [
        {
          tickers: [
            { product_id: 'BTC-USDT', best_bid: '99', best_ask: '100' },
          ],
        },
      ],
    },
    broker: (r) => assert.match(r.body.client_order_id, /^cbnode/),
  },
  kraken: {
    reply: { error: [], result: { txid: ['17'] } },
    message: {
      channel: 'ticker',
      type: 'update',
      data: [{ symbol: 'BTC/USDT', bid: 99, ask: 100 }],
    },
    broker: (r) => assert.equal(r.body.broker, 'AA56 N84G TOOP ELJQ'),
  },
  htx: {
    reply: { status: 'ok', data: '17' },
    message: { ch: 'market.btcusdt.ticker', tick: { bid: 99, ask: 100 } },
    broker: (r) => assert.match(r.body['client-order-id'], /^AA8568bd0c/),
  },
  binance: {
    reply: { orderId: 17 },
    message: { e: 'bookTicker', s: 'BTCUSDT', b: '99', a: '100' },
    broker: (r) =>
      assert.match(
        r.query.newClientOrderId ?? r.body.newClientOrderId,
        /^x-C5MUFJUJ/,
      ),
  },
  bybit: {
    reply: { retCode: 0, result: { orderId: '17' } },
    message: {
      topic: 'orderbook.1.BTCUSDT',
      type: 'snapshot',
      data: { s: 'BTCUSDT', b: [['99', '1']], a: [['100', '1']] },
    },
    broker: (r) => assert.equal(r.headers['x-referer'], 'bybitapinode'),
  },
  okx: {
    reply: { code: '0', msg: '', data: [{ ordId: '17', sCode: '0' }] },
    message: {
      arg: { channel: 'tickers', instId: 'BTC-USDT' },
      data: [{ instId: 'BTC-USDT', bidPx: '99', askPx: '100' }],
    },
    broker: (r) => assert.equal(r.body.tag, '159881cb7207BCDE'),
  },
  bitget: {
    reply: { code: '00000', data: { orderId: '17' } },
    message: {
      action: 'snapshot',
      arg: { channel: 'ticker', instType: 'SPOT', instId: 'BTCUSDT' },
      data: [{ bidPr: '99', askPr: '100' }],
    },
    broker: (r) => assert.equal(r.headers['x-channel-api-code'], 'hbnni'),
  },
  hyperliquid: {
    reply: {
      status: 'ok',
      response: {
        type: 'order',
        data: { statuses: [{ resting: { oid: 17 } }] },
      },
    },
    message: {
      channel: 'bbo',
      data: {
        coin: 'BTC',
        bbo: [
          { px: '99', sz: '1', n: 1 },
          { px: '100', sz: '1', n: 1 },
        ],
        time: Date.now(),
      },
    },
    broker: (r) =>
      assert.deepEqual(r.body.action.builder, {
        b: '0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2',
        f: 100,
      }),
  },
}
function fakeEnv(exchange) {
  const key = exchange.toUpperCase()
  const secret =
    exchange === 'coinbase'
      ? generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
          format: 'pem',
          type: 'pkcs8',
        })
      : randomBytes(32).toString('base64')
  return {
    [key + '_API_KEY']: 'fixture-key',
    [key + '_API_SECRET']: secret,
    [key + '_API_PASSPHRASE']: 'fixture-passphrase',
    HTX_ACCOUNT_ID: '17',
    HYPERLIQUID_PRIVATE_KEY: '0x' + randomBytes(32).toString('hex'),
  }
}
for (const exchange of SUPPORTED_EXCHANGES) {
  const fixture = fixtures[exchange]
  const p = {
    exchange,
    market: exchange === 'hyperliquid' ? 'perp' : 'spot',
    symbol: exchange === 'hyperliquid' ? 'BTC/USDC' : 'BTC/USDT',
  }
  test(exchange + ' signed order retains SDK attribution', async (t) => {
    let order, referral
    const origin = await server(t, (r) => {
      if (exchange === 'hyperliquid') {
        if (r.path === '/info') {
          return {
            allPerpMetas: [{ universe: [{ name: 'BTC', szDecimals: 4 }] }],
            spotMeta: { tokens: [], universe: [] },
            perpDexs: [null],
            userRole: { role: 'user' },
            maxBuilderFee: 100,
          }[r.body.type]
        }
        if (r.body.action?.type === 'setReferrer') {
          referral = r.body.action.code
          return { status: 'ok', response: { type: 'default' } }
        }
      }
      order = r
      return fixture.reply
    })
    const plan = {
      ...p,
      side: 'buy',
      tif: 'IOC',
      price: '100',
      size: '1',
      notional: '100',
    }
    const dry = connectVenue(p, false, {}, origin)
    await assert.rejects(dry.venue.place(plan), /Live flag/)
    assert.equal(order, undefined)
    const { venue } = connectVenue(p, true, fakeEnv(exchange), origin)
    let ack
    try {
      ack = await venue.place(plan)
    } catch (e) {
      throw Error(
        'SDK order failed: ' +
          (e?.message ?? e?.code ?? 'request rejected')
            .split('\n')[0]
            .slice(0, 100),
      )
    }
    assert.equal(ack.id, '17')
    fixture.broker(order)
    if (exchange === 'hyperliquid') {
      for (let i = 0; i < 20 && !referral; i++)
        await new Promise((r) => setTimeout(r, 10))
      assert.equal(referral, 'SIEBLY')
    }
  })
  test(exchange + ' real SDK websocket receives normalized book', async (t) => {
    let subscription
    const origin = await server(
      t,
      () => ({}),
      (ws) => {
        if (exchange === 'kucoin')
          ws.send(JSON.stringify({ type: 'welcome', id: 'mock' }))
        ws.on('message', (raw) => {
          subscription = JSON.parse(raw)
          ws.send(JSON.stringify(fixture.message))
        })
      },
    )
    const { venue } = connectVenue(p, false, {}, origin)
    const ticks = []
    for await (const t of watch([venue], { cycles: 1, durationMs: 2500 }))
      ticks.push(t)
    assert.ok(subscription, 'SDK subscribed')
    assert.deepEqual(
      ticks.map((t) => [t.exchange, t.bid, t.ask]),
      [[exchange, '99', '100']],
    )
  })
}
test('SDK reconnects and restores the Gate subscription', async (t) => {
  let connections = 0
  const p = { exchange: 'gate', symbol: 'BTC/USDT', market: 'spot' }
  const origin = await server(
    t,
    () => ({}),
    (ws) => {
      const n = ++connections
      ws.once('message', () => {
        if (n === 1) ws.close()
        else ws.send(JSON.stringify(fixtures.gate.message))
      })
    },
  )
  const { venue } = connectVenue(p, false, {}, origin)
  const ticks = []
  for await (const tick of watch([venue], { cycles: 1, durationMs: 5000 }))
    ticks.push(tick)
  assert.equal(ticks.length, 1)
  assert.equal(connections, 2)
})
