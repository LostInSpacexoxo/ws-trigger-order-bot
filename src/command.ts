import { BotError } from './errors.js'
import {
  decimal,
  integer,
  validateProduct,
  sameProduct,
  type Product,
  type Action,
} from './model.js'
import { DEFAULT_LIMITS, planOrder, validateLimits } from './planner.js'
import { Journal, journalStatus } from './journal.js'
import { cancelOwned, executeOrder } from './executor.js'
import { connectVenue, HYPERLIQUID_NOTICE } from './venues/index.js'
import { TriggerEvaluator, type Rule } from './triggers.js'
import { watch } from './watch.js'

const help = `ws-trigger-order-bot 0.1.0
Usage: ws-trigger-order-bot <watch|plan|run|status|cancel> [options]

watch   Stream keyless JSONL ticks and optional trigger events
plan    Validate a rule and print a rounded order using a public quote
run     Watch a rule and journal the action (dry-run by default)
status  Inspect intents, acknowledgements, cooldowns and outcomes
cancel  Preview or cancel open orders recorded in the journal

Feed:    --watch-exchange VENUE[,VENUE] --symbol BASE/QUOTE --market spot|perp
         --cycles N --duration-ms MS --rest-fallback
Trigger: --trigger price-above|price-below --threshold PRICE --field bid|ask|mid|last
         --trigger pct-move --move-bps BPS --direction up|down
         --trigger spread-above --spread-bps BPS --spread-source mid|bbo --absolute
Action:  --action-exchange VENUE --action-symbol BASE/QUOTE --action-market spot|perp
         --side buy|sell --size UNITS [--price PRICE] [--tif GTC|IOC]
Limits:  --max-notional-usd 250 --max-open-orders 2 --max-triggers 1
         --cooldown-ms 60000 --max-slippage-bps 30
State:   --journal FILE (default ws-trigger-orders.jsonl)
Writes:  --live (run/cancel only, credentials supplied via environment)`
const flags = new Set(['live', 'rest-fallback', 'absolute', 'help'])
const names = new Set(
  'watch-exchange symbol market cycles duration-ms trigger threshold field move-bps direction spread-bps spread-source action-exchange action-symbol action-market side size price tif max-notional-usd max-open-orders max-triggers cooldown-ms max-slippage-bps journal'.split(
    ' ',
  ),
)
function parse(args: string[]) {
  const values = new Map<string, string>()
  for (let i = 0; i < args.length; i++) {
    const m = /^--([a-z][a-z-]*)(?:=(.*))?$/.exec(args[i])
    if (!m || (!names.has(m[1]) && !flags.has(m[1])))
      throw new BotError(
        'Unknown option. Credentials belong in environment variables.',
      )
    if (values.has(m[1])) throw new BotError('Duplicate option')
    if (flags.has(m[1]) && m[2] !== undefined)
      throw new BotError('Boolean flags take no value')
    const value = flags.has(m[1]) ? 'true' : (m[2] ?? args[++i])
    if (!value || value.startsWith('--'))
      throw new BotError('Missing option value')
    values.set(m[1], value)
  }
  return values
}
export async function command(
  args: string[],
  connect = connectVenue,
  print = (v: unknown) => console.log(JSON.stringify(v)),
) {
  if (!args.length || args[0] === '--help') {
    parse(args)
    console.log(help)
    return
  }
  const [cmd, ...rest] = args,
    v = parse(rest)
  if (v.has('help')) {
    console.log(help)
    return
  }
  const live = v.has('live'),
    path = v.get('journal') ?? 'ws-trigger-orders.jsonl'
  if (live && cmd !== 'run' && cmd !== 'cancel')
    throw new BotError('--live applies to run or cancel')
  if (cmd === 'status' || cmd === 'cancel') {
    for (const key of v.keys())
      if (key !== 'journal' && key !== 'live')
        throw new BotError('This command accepts only journal options')
  }
  if (cmd === 'status') {
    print(journalStatus(path))
    return
  }
  let warned = false
  const target = (p: Product) => {
    if (live && p.exchange === 'hyperliquid' && !warned) {
      console.error(HYPERLIQUID_NOTICE)
      warned = true
    }
    return connect(p, live)
  }
  if (cmd === 'cancel') {
    const j = new Journal(path)
    try {
      print({ type: 'cancel', orders: await cancelOwned(j, target, live) })
    } finally {
      j.close()
    }
    return
  }
  if (!['watch', 'plan', 'run'].includes(cmd))
    throw new BotError('Unknown command. Use --help.')
  const get = (key: string, fallback?: string) => {
    const value = v.get(key) ?? fallback
    if (value === undefined) throw new BotError('--' + key + ' required')
    return value
  }
  const watches = get('watch-exchange')
    .split(',')
    .map(
      (exchange) =>
        ({
          exchange,
          market: get('market', 'spot'),
          symbol: get('symbol'),
        }) as Product,
    )
  watches.forEach(validateProduct)
  const limits = {
    maxNotionalUsd: get('max-notional-usd', DEFAULT_LIMITS.maxNotionalUsd),
    maxSlippageBps: get('max-slippage-bps', DEFAULT_LIMITS.maxSlippageBps),
    maxTriggers: integer(get('max-triggers', '1'), 1),
    maxOpenOrders: integer(get('max-open-orders', '2'), 1),
    cooldownMs: integer(get('cooldown-ms', '60000')),
  }
  validateLimits(limits)
  const rule =
    v.has('trigger') || cmd !== 'watch'
      ? new TriggerEvaluator({
          type: get('trigger') as Rule['type'],
          watches,
          threshold: get(
            v.get('trigger') === 'pct-move'
              ? 'move-bps'
              : v.get('trigger') === 'spread-above'
                ? 'spread-bps'
                : 'threshold',
          ),
          field: get('field', 'mid') as Rule['field'],
          direction: get('direction', 'up') as Rule['direction'],
          absolute: v.has('absolute'),
          spreadSource: get('spread-source', 'mid') as Rule['spreadSource'],
        })
      : undefined
  const action: Action | undefined =
    cmd === 'watch'
      ? undefined
      : {
          exchange: get(
            'action-exchange',
            watches[0].exchange,
          ) as Product['exchange'],
          market: get('action-market', watches[0].market) as Product['market'],
          symbol: get('action-symbol', watches[0].symbol),
          side: get('side') as Action['side'],
          size: get('size'),
          price: v.get('price'),
          tif: get('tif', 'GTC') as Action['tif'],
        }
  if (action) {
    validateProduct(action)
    decimal(action.size)
    if (action.price !== undefined) decimal(action.price)
    if (
      !['buy', 'sell'].includes(action.side) ||
      !['GTC', 'IOC'].includes(action.tif)
    )
      throw new BotError('Invalid side or tif')
  }
  const dest = action ? target(action) : undefined
  if (cmd === 'plan' && action && dest) {
    await Promise.all(
      watches
        .filter((p) => !sameProduct(p, action))
        .map((p) => connect(p, false).venue.rules()),
    )
    print({
      type: 'plan',
      live: false,
      plan: planOrder(
        action,
        await dest.venue.rules(),
        await dest.venue.snapshot(),
        limits,
      ),
    })
    return
  }
  const feeds = watches.map((p) => connect(p, false).venue)
  const cycles = v.has('cycles') ? integer(get('cycles'), 1) : undefined
  const durationMs = v.has('duration-ms')
    ? integer(get('duration-ms'), 1)
    : undefined
  if (durationMs && durationMs > 2147483647)
    throw new BotError('Duration exceeds timer range')
  const j = cmd === 'run' ? new Journal(path) : undefined
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    let count = j?.entries().filter((e) => e.intent.live === live).length ?? 0
    let until = Math.max(
      0,
      ...(j
        ?.entries()
        .filter((e) => e.intent.live === live)
        .map((e) =>
          Math.max(e.intent.cooldownUntil, e.intent.at + limits.cooldownMs),
        ) ?? []),
    )
    if (count >= limits.maxTriggers) {
      print({ type: 'limit', triggers: count })
      return
    }
    for await (const tick of watch(feeds, {
      cycles,
      durationMs,
      restFallback: v.has('rest-fallback'),
      signal: controller.signal,
    })) {
      print({ type: 'tick', ...tick })
      if (!rule?.update(tick) || Date.now() < until) continue
      print({
        type: 'trigger',
        trigger: rule.rule.type,
        exchange: tick.exchange,
        at: tick.at,
      })
      if (j && action && dest) {
        const entry = await executeOrder(j, dest.venue, action, {
          live,
          account: dest.account,
          limits,
          trigger: { rule: rule.rule, tick },
        })
        print({ type: 'order', ...entry })
      }
      until = Date.now() + limits.cooldownMs
      if (++count >= limits.maxTriggers) break
    }
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    j?.close()
  }
}
