// 初始项目。列表与导出复用同一个查询。
const orders = [
  { id: 6, owner: 'B', state: 'done' },
  { id: 5, owner: 'A', state: 'done' },
  { id: 4, owner: 'A', state: 'open' },
  { id: 3, owner: 'A', state: 'done' },
  { id: 2, owner: 'A', state: 'open' },
  { id: 1, owner: 'A', state: 'done' }
]
export function exportOrders({ owner, state }) {
  return orders.filter(o => o.owner === owner).map(o => o.id)
}
export function list(query, page, size) {
  return exportOrders(query).slice((page - 1) * size, page * size)
}

// 每调用一次 lookup 计一次明细查询。
export function details(rows, owner, page, size, lookup) {
  const ids = rows.filter(row => row.owner === owner).slice((page-1)*size,page*size).map(row => row.id)
  return ids.flatMap(id => lookup([id]))
}

// 每笔成功通知按唯一编号入账。初始项目尚未按退款重算积分。
export function refunds() {
  let total = 0, records = 0
  const seen = new Set()
  return function refund(id, cents) {
    if (!seen.has(id)) {
      seen.add(id)
      total += cents
      records++
    }
    return { total, remaining:1000-total, records, points:10, member:true }
  }
}
