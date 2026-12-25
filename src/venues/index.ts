import { BotError } from '../errors.js'
import { createHash } from 'node:crypto'
import {
  sameProduct,
  validateProduct,
  type Product,
  type Venue,
} from '../model.js'
import { subscribeSdk } from '../streams.js'
import { native, type Config } from './common.js'
import { gate } from './gate.js'
import { kucoin } from './kucoin.js'
import { coinbase } from './coinbase.js'
import { kraken } from './kraken.js'
import { hyperliquid } from './hyperliquid.js'
import { htx } from './htx.js'
import { binance } from './binance.js'
import { bybit } from './bybit.js'
import { okx } from './okx.js'
import { bitget } from './bitget.js'

const tracing = [
  'BYBITTRACE',
  'KUCOINTRACE',
  'HTXTRACE',
  'CBTRACE',
  'KRAKENTRACE',
  'GATETRACE',
  'BITGETTRACE',
].some((name) => process.env[name])
export const HYPERLIQUID_NOTICE =
  'Hyperliquid live writes can set the referral code SIEBLY and trigger main-wallet approval of a 0.1% builder fee.'
export function connectVenue(
  product: Product,
  live = false,
  env: NodeJS.ProcessEnv = process.env,
  localOrigin?: string,
) {
  const p = {
    exchange: product.exchange,
    market: product.market,
    symbol: product.symbol,
  }
  validateProduct(p)
  const c: Config = {}
  if (localOrigin) {
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(localOrigin))
      throw new BotError('Expected loopback origin')
    c.baseUrl = localOrigin
    c.wsUrl = localOrigin.replace('http:', 'ws:')
  }
  let account = ''
  if (live === true) {
    if (tracing)
      throw new BotError(
        'Disable SDK HTTP tracing before starting live execution',
      )
    const required = (suffix: string) => {
      const key = p.exchange.toUpperCase() + '_' + suffix
      if (!env[key]?.trim())
        throw new BotError(key + ' required for live execution')
      return env[key]!
    }
    if (p.exchange === 'hyperliquid') c.privateKey = required('PRIVATE_KEY')
    else {
      c.apiKey = required('API_KEY')
      c.apiSecret = required('API_SECRET')
      if (['kucoin', 'okx', 'bitget'].includes(p.exchange))
        c.apiPass = c.apiPassphrase = required('API_PASSPHRASE')
      if (p.exchange === 'htx' && p.market === 'spot')
        c.accountId = required('ACCOUNT_ID')
    }
    account = createHash('sha256')
      .update(
        JSON.stringify([p.exchange, c.apiKey ?? c.privateKey, c.accountId]),
      )
      .digest('hex')
  }
  const factories = {
    gate,
    kucoin,
    coinbase,
    kraken,
    hyperliquid,
    htx,
    binance,
    bybit,
    okx,
    bitget,
  }
  const rest = factories[p.exchange](p, c)
  function guard() {
    if (live !== true) throw new BotError('Live flag required')
  }
  const venue: Venue = {
    rules: rest.rules,
    snapshot: rest.snapshot,
    async openOrders() {
      guard()
      return rest.openOrders()
    },
    async place(plan) {
      guard()
      if (!sameProduct(plan, p)) throw new BotError('Order instrument mismatch')
      return rest.place(plan)
    },
    async cancel(id) {
      guard()
      await rest.cancel(id)
    },
    async subscribe(onTick, onError) {
      const symbol =
        'streamSymbol' in rest
          ? await (rest as ReturnType<typeof hyperliquid>).streamSymbol()
          : native(p)
      return subscribeSdk(p, symbol, c.wsUrl, onTick, onError)
    },
  }
  return { venue, account }
}
