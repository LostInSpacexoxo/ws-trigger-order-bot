import { BotError } from './errors.js'
import type { Tick, Venue } from './model.js'
export interface WatchOptions {
  cycles?: number
  durationMs?: number
  restFallback?: boolean
  signal?: AbortSignal
}
// Bound the queue. An overloaded consumer must never execute from a backlog.
export async function* watch(
  venues: Pick<Venue, 'subscribe' | 'snapshot'>[],
  options: WatchOptions = {},
): AsyncGenerator<Tick> {
  const queue: Tick[] = [],
    stops: (() => void)[] = []
  let done = false,
    error: Error | undefined,
    wake: (() => void) | undefined
  const stop = () => {
    done = true
    wake?.()
  }
  const fail = (e: Error) => {
    error = e
    stop()
  }
  const put = (t: Tick) => {
    if (done) return
    if (queue.length >= 1024)
      return fail(new BotError('Tick consumer overloaded'))
    queue.push(t)
    wake?.()
  }
  options.signal?.addEventListener('abort', stop)
  const timer = options.durationMs
    ? setTimeout(stop, options.durationMs)
    : undefined
  try {
    if (options.signal?.aborted) return
    for (const venue of venues) {
      let last = Date.now(),
        busy = false
      void venue
        .subscribe((t) => {
          last = Date.now()
          put(t)
        }, fail)
        .then((close) => {
          if (done) close()
          else stops.push(close)
        }, fail)
      if (options.restFallback) {
        const poll = setInterval(async () => {
          if (busy || Date.now() - last < 2000) return
          busy = true
          try {
            const t = await venue.snapshot()
            if (Date.now() - last >= 2000) put(t)
          } catch {
            /* Retry at the next interval while the SDK reconnects. */
          } finally {
            busy = false
          }
        }, 2000)
        stops.push(() => clearInterval(poll))
      }
    }
    let count = 0
    while (!done) {
      if (!queue.length)
        await new Promise<void>((r) => {
          wake = r
        })
      if (done) break
      const t = queue.shift()
      if (t) {
        yield t
        if (options.cycles && ++count >= options.cycles) break
      }
    }
    if (error) throw error
  } finally {
    stop()
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', stop)
    for (const close of stops) close()
  }
}
