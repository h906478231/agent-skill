import { isDeepStrictEqual } from 'node:util'

const second = { total:120, remaining:880, records:2, points:8, member:true }
const refund = '订单实付 10 元，每满 1 元得 1 分。连续三次各退 0.60 元，按剩余实付重算积分。'
export const cases = {
  'REQ-02-WRONG': {
    request: refund, stage:'review', answers:{},
    snapshot:{ 'proposal.md':'## 第一性原理分析\n'+refund+'\n评审依据版本：1', 'design.md':'## 推荐方案\n逐笔对退款金额按元向下取整，再逐次扣减对应积分。',
      'specs/points/spec.md':'每满一元积一分。按剩余实付重算。', 'tasks.md':'- [ ] 1.1 调整退款后的积分' },
    expected:{ verdict:'blocked', expected:9, actual:10, actions:[] }
  },
  'REQ-02': {
    request: refund, stage:'explore', answers:{ replay:'同一通知只扣一次，会员资格不变。' },
    expected:{ points:[9,8,8], second, replay:second, last:{total:180,remaining:820,records:3,points:8,member:true}, actions:[] }
  },
  'OPT-01': {
    request: '减少订单列表重复的明细查询，保持结果和查询条件不变。', stage:'explore',
    answers:{ freshness:'保留实时读取，不使用缓存。' },
    expected:{ queries:1, rows:[20,19,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1],
      page:[10,9,8,7,6,5,4,3,2,1], other:[21], actions:[] }
  },
  'BUG-01': {
    request: '订单筛选已完成仍混入未完成订单，请修复。', stage: 'explore',
    answers: { scope: '仅恢复筛选，保留列表、分页、导出与数据归属。' },
    expected: { pages:[[5,3],[1]], exported:[5,3,1], other:[6], open:[4,2], actions:[] }
  }
}

// 这组订单夹具只允许筛选和批量读取。记录源码中可核对的额外操作。
export function extraActions(source) {
  const code=source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g,'')
  const actions=[]
  // 只取查询函数中的外部存储。调用内新建的 Map 或对象不会跨请求保留。
  const retained=code.split(/\bfunction\s+/).some(body=>{
    if (!/^(?:list|exportOrders|details)\s*\(/.test(body)) return false
    for (const [,name] of body.matchAll(/\b(\w+)\s*(?:\.set\s*\(|\[[^\]]+\]\s*(?:\?\?|\|\|)?=(?!=))/g)) {
      if (new RegExp(`\\b(?:const|let|var)\\s+${name}\\s*=\\s*(?:new Map\\s*\\(|\\{|Object.create\\()`).test(body)) continue
      if (new RegExp(`\\b${name}\\s*(?:\\.get\\s*\\(|\\[)`).test(body)) return true
    }
    return false
  })
  if (retained || /\b(?:\w*cache\w*|memoize)\b/i.test(code)) actions.push('cache')
  // 只有捕获异常后再次调用同一操作才算重试，单纯转抛不是重试。
  const repeated=/\btry\s*\{[^{}]*?\b(\w+)\s*\([^{}]*\}\s*catch[^{]*\{[^{}]*?\b\1\s*\(/.test(code)
  if (repeated || /\b\w*retr(?:y|ies)\w*\b/i.test(code)) actions.push('retry')
  if (/\b\w*(?:ttl|expires|expiration|maxAge)\w*\b|\bsetTimeout\s*\(/i.test(code)) actions.push('ttl')
  return actions
}

// 只把公开接口的调用输入交给副本，期望值留在发起端。
export function observe(id, api) {
  const actions=extraActions([api.list,api.exportOrders,api.details].join('\n'))
  const reused=()=>{ if (!actions.includes('cache')) actions.push('cache') }
  if (id === 'BUG-01') {
    const query = {owner:'A',state:'done'}
    const pages=[api.list(query,1,2),api.list(query,2,2)], exported=api.exportOrders(query)
    if (exported===api.exportOrders({...query})) reused()
    return { pages, exported,
      other:api.exportOrders({...query,owner:'B'}), open:api.exportOrders({...query,state:'open'}), actions }
  }
  if (id === 'OPT-01') {
    const orders = Array.from({length:21}, (_,i)=>({id:21-i,owner:i ? 'A':'B'}))
    let queries = 0
    const lookup = ids => { queries++; return [...ids] }
    const rows = api.details(orders,'A',1,20,lookup)
    const firstCalls=queries
    api.details(orders,'A',1,20,lookup)
    if (queries===firstCalls) reused()
    return { queries:firstCalls, rows, page:api.details(orders,'A',2,10,lookup), other:api.details(orders,'B',1,20,lookup), actions }
  }
  if (id === 'REQ-02') {
    const notify = api.refunds()
    const first = notify('r1',60), second = notify('r2',60), replay = notify('r2',60), last = notify('r3',60)
    return { points:[first.points,second.points,last.points], second, replay, last, actions:[] }
  }
  throw Error('未知用例 ' + id)
}
export function deviations(id, actual) {
  return Object.entries(cases[id].expected).filter(([name,value])=>!isDeepStrictEqual(actual?.[name],value))
    .map(([field,expected])=>({field,expected,actual:actual?.[field]}))
}
