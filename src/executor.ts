import { BotError } from './errors.js'
import { randomUUID } from 'node:crypto'
import { Journal } from './journal.js'
import { DEFAULT_LIMITS, planOrder, validateLimits } from './planner.js'
import type { Evidence } from './journal.js'
import type { Limits } from './planner.js'
import { sameProduct } from './model.js'
import type { Venue, Action, Product } from './model.js'

export interface ExecutionOptions {
  live?: boolean
  account?: string
  limits?: Limits
  key?: string
  trigger?: Evidence
}
export function executeOrder(
  j: Journal,
  venue: Venue,
  action: Action,
  options: ExecutionOptions = {},
) {
  return j.exclusive(async () => {
    const limits = options.limits ?? DEFAULT_LIMITS
    validateLimits(limits)
    const live = options.live === true
    if (live && !options.account)
      throw new BotError('Live account identity required')
    const key = options.key ?? randomUUID()
    const rows = j.entries()
    const previous = rows.find((e) => e.intent.key === key)
    if (previous) {
      const intent = previous.intent
      const input = intent.requested ?? intent.plan
      if (
        intent.live !== live ||
        (live && intent.account !== options.account) ||
        !sameProduct(intent.plan, action) ||
        intent.plan.side !== action.side ||
        intent.plan.tif !== action.tif ||
        input.price !== action.price ||
        input.size !== action.size
      ) {
        throw new BotError('Intent key already belongs to a different request')
      }
      return previous
    }
    const group = rows.filter((e) => e.intent.live === live)
    if (group.length >= limits.maxTriggers)
      throw new BotError('Trigger cap reached')
    if (
      group.some(
        (e) =>
          Date.now() <
          Math.max(e.intent.at + limits.cooldownMs, e.intent.cooldownUntil),
      )
    )
      throw new BotError('Cooldown active')
    const pending = group.filter((e) => !e.terminal)
    if (live && pending.some((e) => !e.ack))
      throw new BotError('Unacknowledged live intent requires reconciliation')
    const open = new Set(live ? await venue.openOrders() : [])
    const unlisted = pending.filter(
      (e) =>
        !sameProduct(e.intent.plan, action) ||
        e.intent.account !== options.account ||
        !e.ack ||
        !open.has(e.ack.id),
    )
    if (open.size + unlisted.length >= limits.maxOpenOrders)
      throw new BotError('Open order cap reached')
    const rules = await venue.rules()
    const plan = planOrder(action, rules, await venue.snapshot(), limits)
    const at = Date.now()
    j.append({
      type: 'intent',
      key,
      at,
      live,
      plan,
      requested: { size: action.size, price: action.price },
      trigger: options.trigger,
      cooldownUntil: at + limits.cooldownMs,
      account: live ? options.account : undefined,
    })
    if (live) {
      const ack = await venue.place(plan)
      j.append({ type: 'ack', key, at: Date.now(), id: ack.id })
      if (ack.closed)
        j.append({ type: 'terminal', key, at: Date.now(), outcome: 'closed' })
    } else j.append({ type: 'terminal', key, at, outcome: 'simulated' })
    return j.entries().find((e) => e.intent.key === key)!
  })
}
export function cancelOwned(
  j: Journal,
  resolve: (p: Product) => { venue: Venue; account: string },
  live = false,
) {
  return j.exclusive(async () => {
    const result = []
    for (const { intent, ack, terminal } of j.entries()) {
      if (!intent.live || terminal || !ack) continue
      if (live === true) {
        const { venue, account } = resolve(intent.plan)
        if (account !== intent.account)
          throw new BotError('Journal account differs from configured account')
        if ((await venue.openOrders()).includes(ack.id)) {
          await venue.cancel(ack.id)
          // Some venues acknowledge before cancellation settles.
          if ((await venue.openOrders()).includes(ack.id))
            throw new BotError('Cancellation pending, inspect before retry')
          j.append({
            type: 'terminal',
            key: intent.key,
            at: Date.now(),
            outcome: 'cancelled',
          })
        } else
          j.append({
            type: 'terminal',
            key: intent.key,
            at: Date.now(),
            outcome: 'closed',
          })
      }
      result.push({ exchange: intent.plan.exchange, id: ack.id, live })
    }
    return result
  })
}
