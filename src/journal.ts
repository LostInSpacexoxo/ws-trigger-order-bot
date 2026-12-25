import { BotError } from './errors.js'
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
  constants,
  fstatSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { decimal, integer, validateProduct } from './model.js'
import type { Rule } from './triggers.js'
import type { Plan, Tick } from './model.js'

export interface Evidence {
  rule: Rule
  tick: Tick
}
type Intent = {
  type: 'intent'
  key: string
  at: number
  live: boolean
  plan: Plan
  requested?: { size: string; price?: string }
  trigger?: Evidence
  cooldownUntil: number
  account?: string
}
type AckRecord = { type: 'ack'; key: string; at: number; id: string }
type Terminal = {
  type: 'terminal'
  key: string
  at: number
  outcome: 'simulated' | 'closed' | 'cancelled'
}
export type JournalRecord = Intent | AckRecord | Terminal
export interface Entry {
  intent: Intent
  ack?: AckRecord
  terminal?: Terminal
}
function apply(state: Map<string, Entry>, r: JournalRecord) {
  if (!r || typeof r.key !== 'string' || !r.key.length)
    throw new BotError('Invalid journal key')
  integer(r.at)
  const entry = state.get(r.key)
  if (r.type === 'intent' && !entry) {
    validateProduct(r.plan)
    decimal(r.plan.price)
    decimal(r.plan.size)
    decimal(r.plan.notional)
    if (
      typeof r.live !== 'boolean' ||
      !['buy', 'sell'].includes(r.plan.side) ||
      !['GTC', 'IOC'].includes(r.plan.tif) ||
      (r.live && !r.account) ||
      integer(r.cooldownUntil) < r.at
    )
      throw new BotError('Invalid intent')
    state.set(r.key, { intent: r })
  } else if (
    r.type === 'ack' &&
    entry?.intent.live &&
    !entry.ack &&
    !entry.terminal &&
    typeof r.id === 'string' &&
    r.id.trim()
  ) {
    entry.ack = r
  } else if (
    r.type === 'terminal' &&
    entry &&
    !entry.terminal &&
    ((!entry.intent.live && r.outcome === 'simulated') ||
      (entry.ack && ['closed', 'cancelled'].includes(r.outcome)))
  ) {
    entry.terminal = r
  } else throw new BotError('Invalid journal transition')
}
function replay(content: string) {
  const entries = new Map<string, Entry>()
  if (content && !content.endsWith('\n'))
    throw new BotError('Torn journal record')
  for (const line of content.split('\n').slice(0, -1))
    apply(entries, JSON.parse(line))
  return entries
}
export function readJournal(path: string) {
  return [...replay(readFileSync(path, 'utf8')).values()]
}
export function journalStatus(path: string, now = Date.now()) {
  const orders = readJournal(path)
  function mode(live: boolean) {
    const group = orders.filter((e) => e.intent.live === live)
    const cooldownUntil = group.reduce(
      (latest, e) => Math.max(latest, e.intent.cooldownUntil),
      0,
    )
    return {
      triggers: group.length,
      cooldownUntil,
      coolingDown: now < cooldownUntil,
      unacknowledged: group.filter((e) => !e.ack && !e.terminal).length,
      acknowledgedOpen: group.filter((e) => e.ack && !e.terminal).length,
    }
  }
  return {
    type: 'status',
    triggers: orders.length,
    dryRun: mode(false),
    live: mode(true),
    orders,
  }
}
export class Journal {
  private fd: number
  private state: Map<string, Entry>
  private closed = false
  private busy = false
  constructor(private readonly path: string) {
    const lock = openSync(path + '.lock', 'wx', 0o600)
    let fd: number | undefined
    try {
      writeFileSync(lock, String(process.pid) + '\n')
      fd = openSync(
        path,
        constants.O_RDWR |
          constants.O_APPEND |
          constants.O_CREAT |
          constants.O_NOFOLLOW,
        0o600,
      )
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.nlink !== 1)
        throw new BotError('Journal must be a regular file')
      this.state = replay(readFileSync(fd, 'utf8'))
      this.fd = fd
      const directory = openSync(dirname(path), 'r')
      try {
        fsyncSync(directory)
      } finally {
        closeSync(directory)
      }
    } catch (error) {
      if (fd !== undefined) closeSync(fd)
      unlinkSync(path + '.lock')
      throw error
    } finally {
      closeSync(lock)
    }
  }
  entries() {
    return structuredClone([...this.state.values()])
  }
  async exclusive<T>(fn: () => Promise<T>) {
    if (this.closed || this.busy) throw new BotError('Journal unavailable')
    this.busy = true
    try {
      return await fn()
    } finally {
      this.busy = false
    }
  }
  append(record: JournalRecord) {
    if (this.closed) throw new BotError('Journal closed')
    apply(this.state, structuredClone(record))
    try {
      writeFileSync(this.fd, JSON.stringify(record) + '\n')
      fsyncSync(this.fd)
    } catch (error) {
      // Preserve the lock on I/O failure. Operator inspection is required.
      this.closed = true
      closeSync(this.fd)
      throw error
    }
  }
  close() {
    if (this.busy) throw new BotError('Journal in use')
    if (!this.closed) {
      this.closed = true
      closeSync(this.fd)
      unlinkSync(this.path + '.lock')
    }
  }
}
