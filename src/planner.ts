import { BotError } from './errors.js'
import { D, checkTick, decimal, integer, sameProduct } from './model.js'
import type { Action, Plan, Rules, Tick } from './model.js'

export interface Limits { maxNotionalUsd: string; maxSlippageBps: string; maxOpenOrders: number; maxTriggers: number; cooldownMs: number }
export const DEFAULT_LIMITS: Readonly<Limits> = Object.freeze({ maxNotionalUsd:'250', maxSlippageBps:'30', maxOpenOrders:2, maxTriggers:1, cooldownMs:60000 })
export function validateLimits(l: Limits) {
  decimal(l.maxNotionalUsd)
  decimal(l.maxSlippageBps,true)
  integer(l.maxOpenOrders,1)
  integer(l.maxTriggers,1)
  integer(l.cooldownMs)
}
export function planOrder(action: Action, rules: Rules, quote: Tick, limits: Limits = DEFAULT_LIMITS, now = Date.now()): Plan {
  validateLimits(limits)
  checkTick(quote)
  if (!sameProduct(action,quote) || quote.at > now || now - quote.at > 10000) throw new BotError('Wrong instrument or stale target quote')
  if (!/\/(USD|USDT|USDC)$/.test(action.symbol)) throw new BotError('USD cap requires a USD, USDT or USDC quote')
  if (!['GTC','IOC'].includes(action.tif) || !['buy','sell'].includes(action.side)) throw new BotError('Invalid order type or side')
  const buy = action.side === 'buy'
  const reference = decimal(buy ? quote.ask : quote.bid)
  const requested = action.price === undefined ? reference : decimal(action.price)
  const tick = decimal(rules.tick)
  const lot = decimal(rules.lot)
  const rounding = buy ? D.ROUND_FLOOR : D.ROUND_CEIL
  let price = requested.div(tick).toDecimalPlaces(0,rounding).times(tick)
  if (rules.significantFigures && !price.isInteger()) price = price.toSignificantDigits(rules.significantFigures,rounding)
  const size = decimal(action.size).div(lot).floor().times(lot)
  const qty = size.times(decimal(rules.multiplier))
  const notional = price.times(qty)
  if (price.lte(0) || size.lte(0) || size.lt(decimal(rules.minSize,true)) || notional.lt(decimal(rules.minNotional,true))) throw new BotError('Order below instrument minimum')
  if (D.max(price,reference).times(qty).gt(limits.maxNotionalUsd)) throw new BotError('Notional cap exceeded')
  const adverse = buy ? price.minus(reference) : reference.minus(price)
  if (adverse.times(10000).gt(reference.times(limits.maxSlippageBps))) throw new BotError('Slippage cap exceeded')
  return {...action, price:price.toFixed(), size:size.toFixed(), notional:notional.toFixed()}
}
