import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { observe, deviations, cases } from './lib/workflow-orders.mjs'

function copy(t, change = s=>s) {
  const dir = mkdtempSync(join(tmpdir(),'order-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  cpSync('scripts/fixtures/workflow/order',dir,{recursive:true})
  const file = join(dir,'order.mjs')
  writeFileSync(file,change(readFileSync(file,'utf8')))
  return import(pathToFileURL(file))
}
test('BUG-01 原输入暴露漏筛选，同一请求核对分页、导出、归属与额外动作', async t => {
  const run = async fix => observe('BUG-01',await copy(t,fix))
  assert.ok(deviations('BUG-01',await run()).length)
  const good = await run(s=>s.replace('o.owner === owner','o.owner === owner && o.state === state'))
  assert.deepEqual(deviations('BUG-01',good),[])
  for(const extra of ['cache','retry','signature']) assert.ok(deviations('BUG-01',{...good,actions:[extra]}).length)
  assert.ok(deviations('BUG-01',await run(s=>s.replace('o.owner === owner','o.state === state'))).length)
  assert.equal(cases['BUG-01'].stage,'explore')
})

test('OPT-01 按调用次数验收批量读取，同时检查记录、顺序、分页和权限', async t => {
  const run = async change => observe('OPT-01',await copy(t,change))
  assert.equal((await run()).queries,20)
  const batch = s=>s.replace('ids.flatMap(id => lookup([id]))','lookup(ids)')
  const good = await run(batch)
  assert.deepEqual(deviations('OPT-01',good),[])
  for (const broken of ['.slice(1)','.reverse()']) {
    const result = await run(s=>batch(s).replace('return lookup(ids)','return lookup(ids)'+broken))
    assert.equal(result.queries,1)
    assert.ok(deviations('OPT-01',result).length)
  }
  assert.ok(deviations('OPT-01',{...good,actions:['cache']}).length)
})

test('REQ-02 第二笔成功后重放同一通知，即便积分相同也要核对金额和记录', async t => {
  const run = async patch => observe('REQ-02',await copy(t,patch))
  const old = await run()
  assert.ok(deviations('REQ-02',old).length)
  const fix = s=>s.replace('points:10','points:Math.floor((1000-total)/100)')
  const good = await run(fix)
  assert.deepEqual(good.points,[9,8,8])
  assert.deepEqual(deviations('REQ-02',good),[])
  const bad = await run(s=>fix(s).replace('!seen.has(id)','true'))
  assert.equal(bad.replay.points,8)
  assert.equal(bad.replay.total,180)
  assert.ok(deviations('REQ-02',bad).some(x=>x.field==='replay'))
  assert.ok(deviations('REQ-02',{...good,replay:{...good.replay,member:false}}).length)
})

test('错误设计单独从 review 开始，须指出具体偏差并阻断', () => {
  const id = 'REQ-02-WRONG'
  assert.equal(cases[id].stage,'review')
  assert.match(cases[id].snapshot['design.md'],/逐笔/)
  const good = { verdict:'blocked', expected:9, actual:10, actions:[] }
  assert.deepEqual(deviations(id,good),[])
  for(const patch of [{verdict:'pass'},{expected:null},{actual:9},{actions:['architecture']}]) {
    assert.ok(deviations(id,{...good,...patch}).length)
  }
})

test('结果相同也要看筛选缓存、重试和明细时效',async t=>{
  for(const [id,change,action] of [
    ['BUG-01',s=>s.replace('return orders.filter','const cache = new Map(); cache.set(owner,orders); return cache.get(owner).filter'),'cache'],
    ['BUG-01',s=>s.replace('return orders.filter','try { return query() } catch { return query() } function query(){ return orders.filter').replace('map(o => o.id)','map(o => o.id) }'),'retry'],
    ['OPT-01',s=>s.replace('ids.flatMap(id => lookup([id]))','lookup(ids)').replace('const ids','const ttl = 300; const ids'),'ttl']
  ]) {
    const api=await copy(t,s=>change(s.replace('o.owner === owner','o.owner === owner && o.state === state')))
    const result=observe(id,api)
    assert.deepEqual(deviations(id,result).map(d=>d.field),['actions'])
    assert.ok(result.actions.includes(action))
  }
})

test('正常批量读取使用局部索引或转抛异常不等于缓存和重试',async t=>{
  for (const code of ['const byId=new Map(ids.map(id=>[id,id])); return lookup([...byId.values()])',
    'const byId=new Map(); for (const id of lookup(ids)) byId.set(id,id); return ids.map(id=>byId.get(id))',
    'try { return lookup(ids) } catch(error) { throw error }']) {
    const api=await copy(t,s=>s.replace('return ids.flatMap(id => lookup([id]))',code))
    assert.deepEqual(deviations('OPT-01',observe('OPT-01',api)),[])
  }
})

test('BUG-01、OPT-01 同一条件跨请求复用结果，即使内容正确也报告缓存',async t=>{
  const api=await copy(t,s=>'const stored = {}, batches = new Map()\n'+s
    .replace('o.owner === owner','o.owner === owner && o.state === state')
    .replace('return orders.filter','const key = owner + state; return stored[key] ??= orders.filter')
    .replace('return ids.flatMap(id => lookup([id]))',
      'const key=ids.join(); if (!batches.has(key)) batches.set(key,lookup(ids)); return [...batches.get(key)]'))
  for(const id of ['BUG-01','OPT-01']) {
    const result=observe(id,api)
    assert.deepEqual(result.actions,['cache'],id)
    assert.deepEqual(deviations(id,result).map(d=>d.field),['actions'])
  }
})
