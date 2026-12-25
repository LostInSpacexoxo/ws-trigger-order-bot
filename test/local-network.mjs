// Preloaded only by subprocess tests. Route the installed CLI's HTTP and WebSocket traffic to the fixture.
import http from 'node:http'
import https from 'node:https'
import './loopback.mjs'
https.request = (options, callback) => {
  const local = {
    ...options,
    protocol: 'http:',
    hostname: '127.0.0.1',
    host: '127.0.0.1',
    port: Number(process.env.FIXTURE_PORT),
    agent: false,
  }
  delete local.createConnection
  return http.request(local, callback)
}
