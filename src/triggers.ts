import { BotError } from './errors.js'
import { checkTick, decimal, integer, validateProduct } from './model.js'
import type { Product, Tick } from './model.js'

type Field = 'mid' | 'last' | 'bid' | 'ask'
export interface Rule {
  type: 'price-above' | 'price-below' | 'pct-move' | 'spread-above'
  watches: Product[]
  threshold: string
  field?: Field
  direction?: 'up' | 'down'
  absolute?: boolean
  spreadSource?: 'mid' | 'bbo'
}
export function validateRule(rule: Rule) {
  decimal(rule.threshold)
  if (
    !['price-above', 'price-below', 'pct-move', 'spread-above'].includes(
      rule.type,
    ) ||
    !['mid', 'last', 'bid', 'ask'].includes(rule.field ?? 'mid') ||
    !['up', 'down'].includes(rule.direction ?? 'up') ||
    !['mid', 'bbo'].includes(rule.spreadSource ?? 'mid')
  )
    throw new BotError('Invalid trigger rule')
  if (!rule.watches.length) throw new BotError('A watched venue is required')
  rule.watches.forEach(validateProduct)
  const first = rule.watches[0]
  if (
    rule.watches.some(
      (w) => w.market !== first.market || w.symbol !== first.symbol,
    ) ||
    new Set(rule.watches.map((w) => w.exchange)).size !== rule.watches.length
  )
    throw new BotError('Use distinct venues for the same instrument')
  if (rule.type === 'spread-above' && rule.watches.length !== 2)
    throw new BotError('Spread requires two venues')
}
function price(t: Tick, field: Field) {
  if (field === 'mid')
    return t.bid && t.ask ? decimal(t.bid).plus(t.ask).div(2) : undefined
  return t[field] ? decimal(t[field]) : undefined
}
export class TriggerEvaluator {
  private books = new Map<string, Tick>()
  private baselines = new Map<string, ReturnType<typeof decimal>>()
  private above = new Map<string, boolean>()
  constructor(
    readonly rule: Rule,
    readonly maxAgeMs = 10_000,
  ) {
    validateRule(rule)
    integer(maxAgeMs, 1)
  }
  update(t: Tick, now = Date.now()): boolean {
    checkTick(t)
    const { rule } = this
    if (
      !rule.watches.some(
        (w) =>
          w.exchange === t.exchange &&
          w.symbol === t.symbol &&
          w.market === t.market,
      ) ||
      now - t.at > this.maxAgeMs ||
      t.at > now ||
      t.at < (this.books.get(t.exchange)?.at ?? 0)
    )
      return false
    if (rule.type === 'spread-above' && (!t.bid || !t.ask)) return false
    this.books.set(t.exchange, t)
    let key: string = t.exchange
    let met: boolean
    if (rule.type === 'spread-above') {
      const [a, b] = rule.watches.map((w) => this.books.get(w.exchange))
      if (!a || !b || now - Math.min(a.at, b.at) > this.maxAgeMs) return false
      const spread = (sell: Tick, buy: Tick) => {
        const s = price(sell, rule.spreadSource === 'bbo' ? 'bid' : 'mid')
        const p = price(buy, rule.spreadSource === 'bbo' ? 'ask' : 'mid')
        return !!s && !!p && s.minus(p).times(10000).gt(p.times(rule.threshold))
      }
      met = spread(a, b) || (!!rule.absolute && spread(b, a))
      key = 'spread'
    } else {
      const p = price(t, rule.field ?? 'mid')
      if (!p) return false
      const base = this.baselines.get(key) ?? p
      this.baselines.set(key, base)
      if (rule.type === 'pct-move') {
        const change = rule.direction === 'down' ? base.minus(p) : p.minus(base)
        met = change.times(10000).gte(base.times(rule.threshold))
      } else
        met =
          rule.type === 'price-above'
            ? p.gt(rule.threshold)
            : p.lt(rule.threshold)
    }
    const before = this.above.get(key)
    this.above.set(key, met)
    return (
      met &&
      (before === false ||
        (before === undefined && rule.type === 'spread-above'))
    )
  }
}
