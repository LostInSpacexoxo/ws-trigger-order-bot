import test from 'node:test'
import { executeOrder, cancelOwned } from '../dist/executor.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  TriggerEvaluator,
  Journal,
  planOrder,
  DEFAULT_LIMITS,
} from '../dist/index.js'

const p = { exchange: 'gate', symbol: 'BTC/USDT', market: 'spot' }
const action = { ...p, side: 'buy', tif: 'GTC', size: '1' }
const book = (v, product = p) => ({
  ...product,
  bid: v,
  ask: v,
  at: Date.now(),
})
const rules = {
  tick: '0.05',
  lot: '0.01',
  minSize: '0.01',
  minNotional: '1',
  multiplier: '1',
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'trigger-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'orders.jsonl')
}
for (const [type, direction, baseline, next, threshold] of [
  ['price-above', 'up', '1', '1.000000000000000000000000001', '1'],
  ['price-below', 'down', '1', '0.99999999999999999999999999', '1'],
  ['pct-move', 'up', '100', '100.0001', '0.01'],
  ['pct-move', 'down', '100', '99.9999', '0.01'],
])
  test(type + ' ' + direction, () => {
    const e = new TriggerEvaluator({ type, watches: [p], threshold, direction })
    assert.equal(e.update(book(baseline)), false)
    assert.equal(e.update(book(next)), true)
    assert.equal(e.update(book(next)), false)
  })
test('price edge needs a prior observation on the other side', () => {
  const e = new TriggerEvaluator({
    type: 'price-above',
    watches: [p],
    threshold: '1',
  })
  for (const [price, hit] of [
    ['2', false],
    ['1', false],
    ['2', true],
  ])
    assert.equal(e.update(book(price)), hit)
})
test('ordered and absolute executable spreads, strict threshold and stale counterpart', () => {
  const other = { ...p, exchange: 'okx' }
  for (const absolute of [false, true]) {
    const e = new TriggerEvaluator({
      type: 'spread-above',
      watches: [p, other],
      threshold: '100',
      absolute,
      spreadSource: 'bbo',
    })
    e.update(book('100'))
    assert.equal(e.update(book('101', other)), false)
    assert.equal(e.update(book('102', other)), absolute)
  }
  const e = new TriggerEvaluator({
    type: 'spread-above',
    watches: [p, other],
    threshold: '1',
  })
  e.update({ ...book('110'), at: 500 }, 500)
  assert.equal(e.update({ ...book('100', other), at: 12000 }, 12000), false)
  assert.equal(e.update({ ...book('110'), at: 12001 }, 12001), true)
})
test('planner enforces contract value, rounding, side-aware slippage and size minima', () => {
  const quote = book('100')
  const plan = planOrder(
    { ...action, size: '1.019', price: '100.099' },
    rules,
    quote,
  )
  assert.deepEqual(
    [plan.price, plan.size, plan.notional],
    ['100.05', '1.01', '101.0505'],
  )
  assert.equal(
    planOrder({ ...action, side: 'sell', price: '99.991' }, rules, quote).price,
    '100',
  )
  assert.throws(
    () => planOrder(action, { ...rules, multiplier: '3' }, quote),
    /Notional/,
  )
  assert.throws(
    () => planOrder({ ...action, price: '100.35' }, rules, quote),
    /Slippage/,
  )
  assert.throws(
    () => planOrder({ ...action, size: '0.009' }, rules, quote),
    /minimum/,
  )
  assert.throws(() => planOrder(action, rules, { ...quote, at: 0 }), /stale/)
})
function venue() {
  const open = new Set()
  let writes = 0
  return {
    open,
    get writes() {
      return writes
    },
    rules: async () => rules,
    snapshot: async () => book('100'),
    openOrders: async () => [...open],
    place: async () => {
      writes++
      open.add('mine')
      return { id: 'mine' }
    },
    cancel: async (id) => open.delete(id),
  }
}
test('dry default, durable trigger and cooldown gates, idempotent key', async (t) => {
  const path = fixture(t),
    sdk = venue(),
    j = new Journal(path)
  const r = await executeOrder(j, sdk, action, { key: 'first' })
  assert.equal(r.terminal.outcome, 'simulated')
  assert.equal(sdk.writes, 0)
  assert.deepEqual(await executeOrder(j, sdk, action, { key: 'first' }), r)
  assert.throws(() => new Journal(path), /EEXIST/)
  j.close()
  const reloaded = new Journal(path)
  await assert.rejects(executeOrder(reloaded, sdk, action), /Trigger cap/)
  await assert.rejects(
    executeOrder(reloaded, sdk, action, {
      limits: { ...DEFAULT_LIMITS, maxTriggers: 2 },
    }),
    /Cooldown/,
  )
  reloaded.close()
  appendFileSync(path, '{')
  assert.throws(() => new Journal(path), /Torn/)
})
test('open cap precedes intent, live cancellation intersects account, journal and open IDs', async (t) => {
  const j = new Journal(fixture(t)),
    sdk = venue()
  sdk.open.add('foreign')
  sdk.open.add('foreign2')
  const live = { live: true, account: 'fixture-account' }
  await assert.rejects(executeOrder(j, sdk, action, live), /Open order cap/)
  assert.equal(j.entries().length, 0)
  sdk.open.delete('foreign2')
  await executeOrder(j, sdk, action, live)
  const resolve = () => ({ venue: sdk, account: live.account })
  await cancelOwned(j, resolve)
  assert.ok(sdk.open.has('mine'))
  await assert.rejects(
    cancelOwned(j, () => ({ venue: sdk, account: 'other' }), true),
    /account/,
  )
  await cancelOwned(j, resolve, true)
  assert.deepEqual([...sdk.open], ['foreign'])
  assert.deepEqual(await cancelOwned(j, resolve, true), [])
  j.close()
})
test('ambiguous writes keep their intent after restart and never resubmit on replay', async (t) => {
  const path = fixture(t),
    sdk = venue(),
    j = new Journal(path)
  sdk.place = async () => {
    throw Error('timeout')
  }
  const opts = { live: true, account: 'fixture-account', key: 'uncertain' }
  await assert.rejects(executeOrder(j, sdk, action, opts), /timeout/)
  j.close()
  const replay = new Journal(path)
  assert.equal((await executeOrder(replay, sdk, action, opts)).ack, undefined)
  await assert.rejects(
    executeOrder(replay, sdk, action, { ...opts, key: 'new' }),
    /Trigger cap/,
  )
  replay.close()
})
test('a trade-only message cannot rearm a spread or refresh a stale book', () => {
  const other = { ...p, exchange: 'okx' }
  const e = new TriggerEvaluator({
    type: 'spread-above',
    watches: [p, other],
    threshold: '1',
  })
  e.update(book('101'))
  assert.ok(e.update(book('100', other)))
  assert.equal(e.update({ ...p, at: Date.now(), last: '100' }), false)
  assert.equal(e.update(book('101')), false)
})
test('unacknowledged live intent blocks further keys even when trigger budget remains', async (t) => {
  const j = new Journal(fixture(t)),
    sdk = venue()
  sdk.place = async () => {
    throw Error('timeout')
  }
  const opts = {
    live: true,
    account: 'fixture-account',
    limits: { ...DEFAULT_LIMITS, maxTriggers: 5, cooldownMs: 0 },
  }
  await assert.rejects(executeOrder(j, sdk, action, opts), /timeout/)
  await assert.rejects(executeOrder(j, sdk, action, opts), /reconciliation/)
  j.close()
})
test('REST fallback yields a snapshot when the socket is quiet and unsubscribes', async () => {
  const { watch } = await import('../dist/index.js')
  let closed = false
  const feed = {
    subscribe: async () => () => {
      closed = true
    },
    snapshot: async () => book('100'),
  }
  const ticks = []
  for await (const tick of watch([feed], {
    cycles: 1,
    durationMs: 6000,
    restFallback: true,
  }))
    ticks.push(tick)
  assert.equal(ticks[0].bid, '100')
  assert.ok(closed)
})
test('price tiers round correctly when a sell crosses a boundary', () => {
  const tiered = {
    ...rules,
    tick: '0.1',
    tickSteps: [{ from: '100', tick: '0.5' }],
  }
  assert.equal(
    planOrder({ ...action, side: 'sell', price: '100.01' }, tiered, book('100'))
      .price,
    '100.5',
  )
})
test('library exposes keyless data and journal-scoped write entry points', async (t) => {
  const api = await import('../dist/index.js')
  const { venue } = api.connectVenue(p)
  assert.deepEqual(Object.keys(venue).sort(), [
    'rules',
    'snapshot',
    'subscribe',
  ])
  const j = new Journal(fixture(t))
  assert.deepEqual(await api.cancelOwned(j), [])
  j.close()
})

test('idempotency keys cannot change the action or elevate a simulated order', async (t) => {
  const j = new Journal(fixture(t)),
    sdk = venue(),
    key = 'same'
  await executeOrder(j, sdk, action, { key })
  await assert.rejects(
    executeOrder(j, sdk, { ...action, side: 'sell' }, { key }),
    /different request/,
  )
  await assert.rejects(
    executeOrder(j, sdk, action, {
      key,
      live: true,
      account: 'fixture-account',
    }),
    /different request/,
  )
  assert.equal(sdk.writes, 0)
  j.close()
})
