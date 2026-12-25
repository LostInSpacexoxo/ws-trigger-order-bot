import { BotError } from '../errors.js'
import { D, checkTick, decimal, integer } from '../model.js'
import type { Product, Rules, Tick, Venue } from '../model.js'

export const NETWORK = { timeout: 10000, maxRedirects: 0 }
export interface Config {
  baseUrl?: string
  wsUrl?: string
  apiKey?: string
  apiSecret?: string
  apiPassphrase?: string
  apiPass?: string
  privateKey?: string
  accountId?: string
}
export type Rest = Omit<Venue, 'subscribe'>
export function unit(places: unknown) {
  const n = integer(places)
  if (n > 40) throw new BotError('Unsupported instrument precision')
  return new D(10).pow(-n).toFixed()
}
export function value(v: unknown) {
  if (typeof v !== 'string' && typeof v !== 'number')
    throw new BotError('Missing numeric field')
  if (
    typeof v === 'number' &&
    (!Number.isFinite(v) || Math.abs(v) > Number.MAX_SAFE_INTEGER)
  )
    throw new BotError('Unsafe SDK number')
  const d = new D(v)
  if (!d.isFinite() || Math.abs(d.e) > 60)
    throw new BotError('Unsupported SDK decimal')
  return decimal(d.toFixed(), true).toFixed()
}
export function rules(
  tick: unknown,
  lot: unknown,
  minSize: unknown,
  minNotional: unknown,
  ...contract: [] | [unknown]
): Rules {
  return {
    tick: decimal(value(tick)).toFixed(),
    lot: decimal(value(lot)).toFixed(),
    minSize: value(minSize),
    minNotional: value(minNotional),
    multiplier: decimal(value(contract.length ? contract[0] : 1)).toFixed(),
  }
}
export function tick(
  p: Product,
  bid: unknown,
  ask: unknown,
  last?: unknown,
  at = Date.now(),
): Tick {
  const t = {
    ...p,
    at,
    bid: bid == null ? undefined : value(bid),
    ask: ask == null ? undefined : value(ask),
    last: last == null ? undefined : value(last),
  }
  checkTick(t)
  return t
}
export function requireSymbol(actual: unknown, expected: string) {
  if (actual !== expected)
    throw new BotError('SDK returned a different instrument')
}
export function orderId(v: unknown): string {
  if (typeof v === 'string' && v.trim()) return v
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)
    return String(v)
  throw new BotError('Missing or unsafe exchange order ID')
}
export function exactNumber(v: string) {
  const n = Number(v)
  if (
    !Number.isFinite(n) ||
    !new D(n).eq(v) ||
    Math.abs(n) > Number.MAX_SAFE_INTEGER
  )
    throw new BotError('Value exceeds SDK numeric precision')
  return n
}
export function native(p: Product) {
  const [b, q] = p.symbol.split('/')
  const perp = p.market === 'perp'
  switch (p.exchange) {
    case 'gate':
      return b + '_' + q
    case 'kucoin':
      return perp ? (b === 'BTC' ? 'XBT' : b) + q + 'M' : b + '-' + q
    case 'kraken':
      return perp ? 'PF_' + (b === 'BTC' ? 'XBT' : b) + q : p.symbol
    case 'coinbase':
      return perp ? b + '_' + q + '-PERPETUAL' : b + '-' + q
    case 'okx':
      return b + '-' + q + (perp ? '-SWAP' : '')
    case 'htx':
      return perp ? b + '-' + q : (b + q).toLowerCase()
    case 'hyperliquid':
      return perp ? b : p.symbol
    default:
      return b + q
  }
}

export function completePage<T>(items: T[], limit: number): T[] {
  if (items.length >= limit) throw new BotError('Open order result truncated')
  return items
}
