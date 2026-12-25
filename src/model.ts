import { BotError } from './errors.js'
import { Decimal } from 'decimal.js'

export const SUPPORTED_EXCHANGES = [
  'gate',
  'kucoin',
  'coinbase',
  'hyperliquid',
  'kraken',
  'htx',
  'binance',
  'bybit',
  'okx',
  'bitget',
] as const
export type Exchange = (typeof SUPPORTED_EXCHANGES)[number]
export type Market = 'spot' | 'perp'
export type Side = 'buy' | 'sell'
export interface Product {
  exchange: Exchange
  market: Market
  symbol: string
}
export interface Tick extends Product {
  at: number
  bid?: string
  ask?: string
  last?: string
}
export interface Rules {
  tick: string
  lot: string
  minSize: string
  minNotional: string
  multiplier: string
  tickSteps?: { from: string; tick: string }[]
  significantFigures?: number
}
export interface Action extends Product {
  side: Side
  size: string
  price?: string
  tif: 'GTC' | 'IOC'
}
export interface Plan extends Action {
  price: string
  notional: string
}
export interface Ack {
  id: string
  closed?: boolean
}
export interface Venue {
  rules(): Promise<Rules>
  snapshot(): Promise<Tick>
  subscribe(
    onTick: (tick: Tick) => void,
    onError: (error: Error) => void,
  ): Promise<() => void>
  openOrders(): Promise<string[]>
  place(plan: Plan): Promise<Ack>
  cancel(id: string): Promise<void>
}
export const D = Decimal.clone({ precision: 256 })
export function decimal(value: unknown, zero = false) {
  const s = String(value)
  if (s.length > 60 || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s))
    throw new BotError('Expected an unsigned decimal')
  const d = new D(s)
  if (!zero && d.isZero()) throw new BotError('Expected a positive decimal')
  return d
}
export function integer(value: unknown, min = 0) {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < min)
    throw new BotError('Invalid integer option')
  return n
}
export function validateProduct(p: Product) {
  if (
    !SUPPORTED_EXCHANGES.includes(p.exchange) ||
    !['spot', 'perp'].includes(p.market) ||
    !/^[A-Z0-9]+\/[A-Z0-9]+$/.test(p.symbol)
  )
    throw new BotError('Invalid exchange, market or BASE/QUOTE symbol')
}
export function sameProduct(a: Product, b: Product) {
  return (
    a.exchange === b.exchange && a.market === b.market && a.symbol === b.symbol
  )
}
export function checkTick(t: Tick) {
  validateProduct(t)
  integer(t.at)
  if (!t.bid && !t.ask && !t.last) throw new BotError('Empty tick')
  for (const p of [t.bid, t.ask, t.last]) if (p !== undefined) decimal(p)
  if (t.bid && t.ask && decimal(t.bid).gt(t.ask))
    throw new BotError('Crossed book')
}
