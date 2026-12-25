import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp,rm,writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { server } from './loopback.mjs'
const exec = promisify(execFile)
const cli = (...args)=>exec(process.execPath,['dist/cli.js',...args],{env:{PATH:process.env.PATH}})
test('credential-like flags never echo their argument, live requires credentials and prints notice',async()=>{
  for (const flag of ['--api-key','--private-key','--secret=fixture-value']) {
    await assert.rejects(cli('watch',flag,'fixture-value'),e=>e.code===1 && /environment/.test(e.stderr) && !e.stderr.includes('fixture-value'))
  }
  await assert.rejects(cli('run','--live','--watch-exchange','gate','--symbol','BTC/USDC','--trigger','price-above','--threshold','1','--side','buy','--size','1','--action-exchange','hyperliquid','--action-market','perp'),
    e=>e.stderr.includes('main-wallet approval of a 0.1% builder fee') && e.stderr.includes('HYPERLIQUID_PRIVATE_KEY required'))
  await assert.rejects(cli('plan','--live'),e=>/--live applies/.test(e.stderr))
})
test('actual CLI watch, plan, run, restart, status and cancel on a deterministic exchange',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'trigger-cli-')), journal = join(dir,'orders.jsonl')
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const origin = await server(t,({path})=>{
    if (path.endsWith('/currency_pairs/BTC_USDT')) return {precision:2,amount_precision:3,min_base_amount:'0.001',min_quote_amount:'1'}
    if (path.endsWith('/tickers')) return [{highest_bid:'100',lowest_ask:'100.10',last:'100'}]
    throw Error('Unexpected request')
  },ws=>ws.on('message',()=>{
    for (const price of ['99','101']) ws.send(JSON.stringify({channel:'spot.tickers',event:'update',result:{currency_pair:'BTC_USDT',highest_bid:price,lowest_ask:price,last:price}}))
  }))
  const run = async (...args)=>{
    const {stdout} = await exec(process.execPath,['--import','./test/local-network.mjs','dist/cli.js',...args],{timeout:8000,env:{PATH:process.env.PATH,FIXTURE_PORT:new URL(origin).port}})
    return stdout.trim().split('\n').map(s=>JSON.parse(s))
  }
  const feed = ['--watch-exchange','gate','--symbol','BTC/USDT']
  const order = [...feed,'--trigger','price-above','--threshold','100','--side','buy','--size','0.1259']
  const ticks = await run('watch',...feed,'--cycles','2','--duration-ms','2000')
  assert.deepEqual(ticks.map(t=>t.bid),['99','101'])
  const [plan] = await run('plan',...order)
  assert.deepEqual(plan.plan,{exchange:'gate',market:'spot',symbol:'BTC/USDT',side:'buy',size:'0.125',price:'100.1',tif:'GTC',notional:'12.5125'})
  const result = await run('run',...order,'--journal',journal,'--duration-ms','2000')
  assert.deepEqual(result.map(e=>e.type),['tick','tick','trigger','order'])
  assert.equal(result.at(-1).terminal.outcome,'simulated')
  assert.deepEqual(await run('run',...order,'--journal',journal),[{type:'limit',triggers:1}])
  assert.equal((await run('status','--journal',journal))[0].triggers,1)
  assert.deepEqual(await run('cancel','--journal',journal),[{type:'cancel',orders:[]}])
  await writeFile(journal,'')
  assert.deepEqual((await run('status','--journal',journal))[0].dryRun,{triggers:0,cooldownUntil:0,coolingDown:false,unacknowledged:0,acknowledgedOpen:0})
})
