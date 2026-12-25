import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'

// Guard the actual socket boundary as SDKs can select different HTTP transports.
const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const opts = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (typeof opts === 'object' && opts.host !== '127.0.0.1')
    throw Error('External connection disabled in offline tests')
  return connect.apply(this, args)
}
export async function server(t, route, onSocket) {
  const app = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString()
    const url = new URL(req.url, 'http://127.0.0.1')
    const body = raw.startsWith('{')
      ? JSON.parse(raw)
      : Object.fromEntries(new URLSearchParams(raw))
    try {
      const result = await route({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body,
      })
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(result))
    } catch {
      res.writeHead(500).end('{}')
    }
  })
  const sockets = new WebSocketServer({ server: app })
  sockets.on('connection', (ws) => onSocket?.(ws))
  app.listen(0, '127.0.0.1')
  await once(app, 'listening')
  t.after(async () => {
    for (const ws of sockets.clients) ws.terminate()
    sockets.close()
    app.closeAllConnections()
    await new Promise((resolve) => app.close(resolve))
  })
  return 'http://127.0.0.1:' + app.address().port
}
