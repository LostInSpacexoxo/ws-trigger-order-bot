import {
  cancelOwned as cancelRecorded,
  executeOrder as executeGuarded,
  type ExecutionOptions,
} from './executor.js'
import type { Journal } from './journal.js'
import type { Product, Action } from './model.js'
import { connectVenue as adapter, HYPERLIQUID_NOTICE } from './venues/index.js'

export * from './model.js'
export * from './triggers.js'
export * from './planner.js'
export * from './journal.js'
export { normalizeMessage } from './streams.js'
export * from './watch.js'
export { HYPERLIQUID_NOTICE }

export function connectVenue(product: Product) {
  const { rules, snapshot, subscribe } = adapter(product).venue
  return { venue: { rules, snapshot, subscribe } }
}

export type OrderOptions = Omit<ExecutionOptions, 'account'>
export async function executeOrder(
  journal: Journal,
  action: Action,
  options: OrderOptions = {},
) {
  const live = options.live === true
  if (live && action.exchange === 'hyperliquid')
    console.error(HYPERLIQUID_NOTICE)
  const { venue, account } = adapter(action, live)
  return executeGuarded(journal, venue, action, { ...options, account })
}

export function cancelOwned(
  journal: Journal,
  options: { live?: boolean } = {},
) {
  let warned = false
  return cancelRecorded(
    journal,
    (product) => {
      if (product.exchange === 'hyperliquid' && !warned) {
        console.error(HYPERLIQUID_NOTICE)
        warned = true
      }
      return adapter(product, true)
    },
    options.live === true,
  )
}
