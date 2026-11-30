#!/usr/bin/env node
/**
 * 浏览器收藏网页管理脚本
 *
 * 作用：在本机一个 JSON 文件里记录收藏的网页，支持添加、列出、搜索、修改、删除、
 * 从 Chromium 系浏览器（Chrome、Edge、Brave、Vivaldi、Arc、Chromium）导入书签，
 * 导入任意浏览器导出的 HTML 书签文件（Netscape 格式，Chrome、Edge、Firefox、Safari 都能导出），
 * 导出为 Markdown、浏览器可导入的 HTML 或 JSON，以及生成可搜索、可筛选的可视化查看页面。
 *
 * 设计约束：
 * 1. 只读浏览器的书签文件，从不写入，避免和浏览器同步冲突或损坏用户数据。
 * 2. 同一网址只保留一条：按规范化网址去重（主机名小写、去掉末尾斜杠和 utm_* 参数）。
 * 3. 数据文件默认在 ~/.claude/browser-bookmarks/bookmarks.json，
 *    可用环境变量 BROWSER_BOOKMARKS_FILE 改位置（测试也用它隔离数据）。
 * 4. 写文件先写临时文件再改名，写到一半中断不会留下损坏的数据文件。
 * 5. 只依赖 Node 内置模块（Node >= 18，用到内置 fetch）。
 */

import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'

const DEFAULT_FILE = path.join(os.homedir(), '.claude', 'browser-bookmarks', 'bookmarks.json')
const STORE_FILE = process.env.BROWSER_BOOKMARKS_FILE || DEFAULT_FILE
const VIEW_TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'view.html')
const BOOLEAN_FLAGS = new Set(['json', 'dry-run', 'no-fetch', 'no-open', 'help'])
const FETCH_TIMEOUT_MS = 5000

const USAGE = `用法：node bookmarks.mjs <命令> [参数]

  add <网址> [--title 标题] [--tags a,b] [--folder 文件夹] [--note 备注] [--no-fetch]
  list [--tag 标签] [--folder 文件夹] [--source 来源] [--limit 条数，0 为全部]
  search <关键词...> [--limit 条数]
  update <编号|网址> [--title] [--note] [--folder] [--add-tags a,b] [--remove-tags a,b]
  remove <编号|网址>...
  tags
  browsers
  import [--browser chrome|edge|brave|vivaldi|arc|chromium|all] [--profile 名称] [--dry-run]
  import --file <书签文件> [--dry-run]   Chromium 的 Bookmarks 文件或浏览器导出的 HTML 书签
  export [--format md|html|json] [--out 文件]
  view [--out 文件] [--no-open]   生成可视化查看页面并用默认浏览器打开

通用参数：--json 输出 JSON。数据文件：${STORE_FILE}`

class UserError extends Error {}

// ---------- 参数解析 ----------

/** 把 argv 拆成位置参数与 --key value 选项；布尔选项不吃后面的值。 */
function parseArgs(argv) {
  const positional = []
  const options = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const key = eq > 0 ? arg.slice(2, eq) : arg.slice(2)
    if (eq > 0) options[key] = arg.slice(eq + 1)
    else if (BOOLEAN_FLAGS.has(key)) options[key] = true
    else if (i + 1 < argv.length) options[key] = argv[++i]
    else throw new UserError(`参数 --${key} 缺少值`)
  }
  return { positional, options }
}

const splitList = value => (value ? String(value).split(/[,，]/).map(s => s.trim()).filter(Boolean) : [])

function parseLimit(value, fallback) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 0) throw new UserError(`--limit 必须是非负整数：${value}`)
  return n
}

// ---------- 网址 ----------

/** 解析并校验网址，只接受 http 与 https。 */
function parseUrl(raw) {
  let url
  try {
    url = new URL(String(raw).trim())
  } catch {
    throw new UserError(`不是有效的网址：${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UserError(`只支持 http/https 网址：${raw}`)
  return url
}

/** 去重用的规范化网址：去掉 utm_* 参数与非根路径末尾的斜杠。 */
function normalizeUrl(raw) {
  const url = parseUrl(raw)
  for (const key of [...url.searchParams.keys()]) if (key.toLowerCase().startsWith('utm_')) url.searchParams.delete(key)
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) url.pathname = url.pathname.replace(/\/+$/, '')
  return url.href
}

const idOf = normalized => createHash('sha1').update(normalized).digest('hex').slice(0, 8)

// ---------- 数据文件 ----------

function loadStore() {
  if (!existsSync(STORE_FILE)) return { version: 1, bookmarks: [] }
  let data
  try {
    data = JSON.parse(readFileSync(STORE_FILE, 'utf8'))
  } catch (error) {
    throw new UserError(`数据文件无法解析，请检查 ${STORE_FILE}：${error.message}`)
  }
  if (!Array.isArray(data.bookmarks)) throw new UserError(`数据文件格式不对，缺少 bookmarks 数组：${STORE_FILE}`)
  return data
}

function saveStore(store) {
  mkdirSync(path.dirname(STORE_FILE), { recursive: true })
  const tmp = `${STORE_FILE}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`)
  renameSync(tmp, STORE_FILE)
}

/** 按编号前缀（至少 4 位）或网址查找一条收藏；匹配多条时报错，不猜。 */
function findOne(store, ref) {
  let matches
  if (/^[0-9a-f]{4,8}$/i.test(ref)) {
    matches = store.bookmarks.filter(b => b.id.startsWith(ref.toLowerCase()))
  } else {
    const key = normalizeUrl(ref)
    matches = store.bookmarks.filter(b => normalizeUrl(b.url) === key)
  }
  if (matches.length === 0) throw new UserError(`找不到收藏：${ref}`)
  if (matches.length > 1) throw new UserError(`编号 ${ref} 匹配到 ${matches.length} 条，请多给几位`)
  return matches[0]
}

function newBookmark({ url, title, tags = [], folder = '', note = '', source = 'manual', addedAt }) {
  const now = new Date().toISOString()
  return {
    id: idOf(normalizeUrl(url)),
    url,
    title: title || new URL(url).hostname,
    tags: [...new Set(tags)],
    folder,
    note,
    source,
    addedAt: addedAt || now,
    updatedAt: now,
  }
}

// ---------- 输出 ----------

function formatLine(b) {
  const parts = [`${b.id}  ${b.title}`, `          ${b.url}`]
  const meta = []
  if (b.tags.length) meta.push(b.tags.map(t => `#${t}`).join(' '))
  if (b.folder) meta.push(`文件夹：${b.folder}`)
  if (b.note) meta.push(`备注：${b.note}`)
  if (meta.length) parts.push(`          ${meta.join('  ')}`)
  return parts.join('\n')
}

function printList(items, total, options, emptyText) {
  if (options.json) return console.log(JSON.stringify({ total, items }, null, 2))
  if (items.length === 0) return console.log(emptyText)
  console.log(items.map(formatLine).join('\n'))
  console.log(items.length < total ? `\n显示 ${items.length} / ${total} 条，用 --limit 0 查看全部` : `\n共 ${total} 条`)
}

const byNewest = (a, b) => (a.addedAt < b.addedAt ? 1 : a.addedAt > b.addedAt ? -1 : 0)

// ---------- 抓取标题 ----------

/** 读取网页 <title>；失败返回空串，由调用方退回用主机名。 */
async function fetchTitle(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok || !String(res.headers.get('content-type')).includes('html')) return ''
    const html = (await res.text()).slice(0, 200_000)
    const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
    return match ? decodeEntities(match[1]).replace(/\s+/g, ' ').trim() : ''
  } catch {
    return ''
  }
}

function decodeEntities(text) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : all
    }
    return named[code.toLowerCase()] ?? all
  })
}

// ---------- 浏览器 ----------

/** 各平台 Chromium 系浏览器的用户数据目录（相对于平台基准目录）。 */
const BROWSERS = {
  chrome: { name: 'Google Chrome', darwin: 'Google/Chrome', linux: 'google-chrome', win32: 'Google/Chrome/User Data' },
  edge: { name: 'Microsoft Edge', darwin: 'Microsoft Edge', linux: 'microsoft-edge', win32: 'Microsoft/Edge/User Data' },
  brave: { name: 'Brave', darwin: 'BraveSoftware/Brave-Browser', linux: 'BraveSoftware/Brave-Browser', win32: 'BraveSoftware/Brave-Browser/User Data' },
  vivaldi: { name: 'Vivaldi', darwin: 'Vivaldi', linux: 'vivaldi', win32: 'Vivaldi/User Data' },
  arc: { name: 'Arc', darwin: 'Arc/User Data', win32: 'Packages/TheBrowserCompany.Arc_ttt1ap7aakyb4/LocalCache/Local/Arc/User Data' },
  chromium: { name: 'Chromium', darwin: 'Chromium', linux: 'chromium', win32: 'Chromium/User Data' },
}

function platformBase() {
  const home = os.homedir()
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support')
  if (process.platform === 'win32') return process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  return process.env.XDG_CONFIG_HOME || path.join(home, '.config')
}

/** 列出本机每个有书签文件的浏览器 profile，profile 显示名取自 Local State。 */
function detectProfiles() {
  const base = platformBase()
  const found = []
  for (const [key, browser] of Object.entries(BROWSERS)) {
    const rel = browser[process.platform]
    if (!rel) continue
    const root = path.join(base, rel)
    if (!existsSync(root)) continue
    let names = {}
    try {
      names = JSON.parse(readFileSync(path.join(root, 'Local State'), 'utf8')).profile?.info_cache ?? {}
    } catch {}
    for (const dir of readdirSync(root)) {
      const file = path.join(root, dir, 'Bookmarks')
      if (!existsSync(file) || !statSync(file).isFile()) continue
      found.push({ browser: key, browserName: browser.name, profile: dir, profileName: names[dir]?.name || dir, file })
    }
  }
  return found
}

/** Chromium 的 date_added 是从 1601-01-01 起的微秒数。 */
function chromeTimeToIso(value) {
  const micro = Number(value)
  if (!Number.isFinite(micro) || micro <= 0) return undefined
  const ms = micro / 1000 - 11644473600000
  return ms > 0 ? new Date(ms).toISOString() : undefined
}

/** 深度优先遍历书签树，产出每个网址节点和它所在的文件夹路径。 */
function* walkChromeBookmarks(data) {
  const rootNames = { bookmark_bar: '书签栏', other: '其他书签', synced: '移动设备书签' }
  function* walk(node, trail) {
    if (node.type === 'url') yield { node, folder: trail.join('/') }
    for (const child of node.children ?? []) yield* walk(child, node.type === 'folder' ? [...trail, node.name] : trail)
  }
  for (const [key, root] of Object.entries(data.roots ?? {})) {
    if (!root || typeof root !== 'object' || !Array.isArray(root.children)) continue
    for (const child of root.children) yield* walk(child, [rootNames[key] || root.name || key])
  }
}

/** 把 Chromium 书签树转成统一的导入条目。 */
function* chromeEntries(data) {
  for (const { node, folder } of walkChromeBookmarks(data)) {
    yield { url: node.url, title: node.name, folder, addedAt: chromeTimeToIso(node.date_added) }
  }
}

/** 取 HTML 标签属性，属性名不区分大小写；值做实体解码。 */
function htmlAttrs(text) {
  const attrs = {}
  for (const m of text.matchAll(/([A-Za-z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '')
  }
  return attrs
}

const htmlText = s => decodeEntities(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()

/**
 * 解析浏览器导出的 Netscape 书签 HTML。
 * 结构：<H3>文件夹名</H3> 后面紧跟的 <DL> 是它的内容，</DL> 结束；<A HREF> 是书签，后面可选 <DD> 备注。
 * 浏览器的书签栏文件夹（PERSONAL_TOOLBAR_FOLDER，Edge 叫「收藏夹栏」）统一记为「书签栏」，与直接导入保持一致。
 */
function netscapeEntries(html) {
  const token = /<(\/?)(dl|h3|a|dd)\b([^>]*)>/gi
  const lower = html.toLowerCase()
  const entries = []
  const stack = []
  let pendingFolder = null
  let last = null
  let m
  while ((m = token.exec(html))) {
    const [, closing, rawTag, attrText] = m
    const tag = rawTag.toLowerCase()
    if (tag === 'dl') {
      if (closing) stack.pop()
      else stack.push(pendingFolder)
      pendingFolder = null
      continue
    }
    if (closing) continue
    if (tag === 'dd') {
      const end = html.slice(token.lastIndex).search(/<(dt|dl|\/dl)\b/i)
      const note = htmlText(end < 0 ? html.slice(token.lastIndex) : html.slice(token.lastIndex, token.lastIndex + end))
      if (last && note) last.note = note
      continue
    }
    const close = lower.indexOf(`</${tag}>`, token.lastIndex)
    if (close < 0) continue
    const text = htmlText(html.slice(token.lastIndex, close))
    token.lastIndex = close + tag.length + 3
    const attrs = htmlAttrs(attrText)
    if (tag === 'h3') {
      pendingFolder = attrs.personal_toolbar_folder === 'true' ? '书签栏' : text || '未命名文件夹'
      last = null
      continue
    }
    const seconds = Number(attrs.add_date)
    last = {
      url: attrs.href || '',
      title: text,
      folder: stack.filter(Boolean).join('/'),
      tags: splitList(attrs.tags),
      addedAt: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : undefined,
    }
    entries.push(last)
  }
  return entries
}

/** 读书签文件并按内容判断格式：JSON 当作 Chromium Bookmarks，其余当作 HTML 书签。 */
function readBookmarkFile(file) {
  let text
  try {
    text = readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
  } catch (error) {
    throw new UserError(`读取书签文件失败：${file}：${error.message}`)
  }
  if (/^\s*\{/.test(text)) {
    try {
      return [...chromeEntries(JSON.parse(text))]
    } catch (error) {
      throw new UserError(`书签文件不是有效的 JSON：${file}：${error.message}`)
    }
  }
  if (/<!DOCTYPE NETSCAPE-Bookmark-file-1>|<dl\b/i.test(text)) return netscapeEntries(text)
  throw new UserError(`无法识别的书签文件格式：${file}。支持 Chromium 的 Bookmarks 文件和浏览器导出的 HTML 书签`)
}

// ---------- 导出 ----------

const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** 按 folder 路径建树，没有文件夹的收藏放在根下。 */
function buildFolderTree(items) {
  const root = { folders: new Map(), items: [] }
  for (const b of items) {
    let node = root
    for (const part of b.folder ? b.folder.split('/') : []) {
      if (!node.folders.has(part)) node.folders.set(part, { folders: new Map(), items: [] })
      node = node.folders.get(part)
    }
    node.items.push(b)
  }
  return root
}

function exportHtml(items) {
  const lines = [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
  ]
  const render = (node, depth) => {
    const pad = '    '.repeat(depth)
    lines.push(`${pad}<DL><p>`)
    for (const [name, child] of node.folders) {
      lines.push(`${pad}    <DT><H3>${escapeHtml(name)}</H3>`)
      render(child, depth + 1)
    }
    for (const b of node.items) {
      const added = Math.floor(new Date(b.addedAt).getTime() / 1000)
      const tags = b.tags.length ? ` TAGS="${escapeHtml(b.tags.join(','))}"` : ''
      lines.push(`${pad}    <DT><A HREF="${escapeHtml(b.url)}" ADD_DATE="${added}"${tags}>${escapeHtml(b.title)}</A>`)
      if (b.note) lines.push(`${pad}    <DD>${escapeHtml(b.note)}`)
    }
    lines.push(`${pad}</DL><p>`)
  }
  render(buildFolderTree(items), 0)
  return `${lines.join('\n')}\n`
}

function exportMarkdown(items) {
  const lines = ['# 收藏网页', '']
  const groups = new Map()
  for (const b of items) {
    const key = b.folder || '未分类'
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(b)
  }
  for (const [folder, list] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`## ${folder}`, '')
    for (const b of list) {
      const tags = b.tags.length ? ` ${b.tags.map(t => `\`#${t}\``).join(' ')}` : ''
      const note = b.note ? ` —— ${b.note}` : ''
      lines.push(`- [${b.title.replace(/[[\]]/g, '\\$&')}](${b.url})${tags}${note}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

// ---------- 可视化页面 ----------

/** 把收藏填进页面模板。JSON 里的 < 全部转义，收藏标题里出现 </script> 也不会提前结束脚本块。 */
function renderView(store) {
  const payload = { generatedAt: new Date().toISOString(), bookmarks: [...store.bookmarks].sort(byNewest) }
  const json = JSON.stringify(payload).replace(/</g, '\\u003c')
  return readFileSync(VIEW_TEMPLATE, 'utf8').replace('__BOOKMARK_DATA__', () => json)
}

/** 用系统默认程序打开文件；打不开时静默，调用方已打印文件路径。 */
function openInBrowser(file) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', file]] : ['xdg-open', [file]]
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true })
    child.on('error', () => {})
    child.unref()
  } catch {}
}

// ---------- 命令 ----------

const commands = {
  async add({ positional, options }) {
    const raw = positional[0]
    if (!raw) throw new UserError('add 需要网址')
    const url = parseUrl(raw).href
    const store = loadStore()
    const key = normalizeUrl(url)
    const existing = store.bookmarks.find(b => normalizeUrl(b.url) === key)
    if (existing) {
      if (options.json) return console.log(JSON.stringify({ status: 'exists', bookmark: existing }, null, 2))
      return console.log(`已收藏过，未重复添加：\n${formatLine(existing)}`)
    }
    let title = options.title
    if (!title && !options['no-fetch']) title = await fetchTitle(url)
    const bookmark = newBookmark({ url, title, tags: splitList(options.tags), folder: options.folder || '', note: options.note || '' })
    store.bookmarks.push(bookmark)
    saveStore(store)
    if (options.json) return console.log(JSON.stringify({ status: 'added', bookmark }, null, 2))
    console.log(`已收藏：\n${formatLine(bookmark)}`)
  },

  list({ options }) {
    const { bookmarks } = loadStore()
    const folder = options.folder
    const matched = bookmarks
      .filter(b => !options.tag || b.tags.includes(options.tag))
      .filter(b => !folder || b.folder === folder || b.folder.startsWith(`${folder}/`))
      .filter(b => !options.source || b.source === options.source || b.source.startsWith(`${options.source}:`))
      .sort(byNewest)
    const limit = parseLimit(options.limit, 50)
    printList(limit ? matched.slice(0, limit) : matched, matched.length, options, bookmarks.length ? '没有符合条件的收藏' : '还没有收藏')
  },

  search({ positional, options }) {
    const words = positional.map(w => w.toLowerCase()).filter(Boolean)
    if (words.length === 0) throw new UserError('search 需要关键词')
    const { bookmarks } = loadStore()
    const matched = bookmarks
      .filter(b => {
        const text = [b.title, b.url, b.folder, b.note, ...b.tags].join('\n').toLowerCase()
        return words.every(w => text.includes(w))
      })
      .sort(byNewest)
    const limit = parseLimit(options.limit, 20)
    printList(limit ? matched.slice(0, limit) : matched, matched.length, options, `没有找到包含「${positional.join(' ')}」的收藏`)
  },

  update({ positional, options }) {
    if (!positional[0]) throw new UserError('update 需要编号或网址')
    const store = loadStore()
    const b = findOne(store, positional[0])
    let changed = false
    for (const field of ['title', 'note', 'folder']) {
      if (options[field] !== undefined) {
        b[field] = String(options[field])
        changed = true
      }
    }
    const add = splitList(options['add-tags'])
    const remove = new Set(splitList(options['remove-tags']))
    if (add.length || remove.size) {
      b.tags = [...new Set([...b.tags, ...add])].filter(t => !remove.has(t))
      changed = true
    }
    if (!changed) throw new UserError('update 没有要改的内容：可用 --title --note --folder --add-tags --remove-tags')
    b.updatedAt = new Date().toISOString()
    saveStore(store)
    if (options.json) return console.log(JSON.stringify({ status: 'updated', bookmark: b }, null, 2))
    console.log(`已修改：\n${formatLine(b)}`)
  },

  remove({ positional, options }) {
    if (positional.length === 0) throw new UserError('remove 需要编号或网址')
    const store = loadStore()
    const targets = positional.map(ref => findOne(store, ref))
    const ids = new Set(targets.map(b => b.id))
    store.bookmarks = store.bookmarks.filter(b => !ids.has(b.id))
    saveStore(store)
    if (options.json) return console.log(JSON.stringify({ status: 'removed', items: targets }, null, 2))
    console.log(`已删除 ${targets.length} 条：\n${targets.map(formatLine).join('\n')}`)
  },

  tags({ options }) {
    const counts = new Map()
    for (const b of loadStore().bookmarks) for (const t of b.tags) counts.set(t, (counts.get(t) || 0) + 1)
    const rows = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, count]) => ({ tag, count }))
    if (options.json) return console.log(JSON.stringify(rows, null, 2))
    console.log(rows.length ? rows.map(r => `#${r.tag}  ${r.count}`).join('\n') : '还没有标签')
  },

  browsers({ options }) {
    const profiles = detectProfiles()
    if (options.json) return console.log(JSON.stringify(profiles, null, 2))
    if (profiles.length === 0) return console.log('没有找到 Chromium 系浏览器的书签文件')
    console.log(profiles.map(p => `${p.browser}\t${p.profile}（${p.profileName}）\t${p.file}`).join('\n'))
  },

  import({ options }) {
    let sources
    if (options.file) {
      // Chromium 的书签文件都叫 Bookmarks，用所在目录名区分；导出的 HTML 用文件名区分。
      const name = path.basename(options.file)
      sources = [{ browser: 'file', profile: name === 'Bookmarks' ? path.basename(path.dirname(options.file)) : name, file: options.file }]
    } else {
      const browser = options.browser || 'all'
      if (browser !== 'all' && !BROWSERS[browser]) throw new UserError(`不支持的浏览器：${browser}，可选 ${Object.keys(BROWSERS).join('、')}、all`)
      sources = detectProfiles()
        .filter(p => browser === 'all' || p.browser === browser)
        .filter(p => !options.profile || p.profile === options.profile || p.profileName === options.profile)
      if (sources.length === 0) throw new UserError('没有找到符合条件的浏览器书签文件，先运行 browsers 查看本机有哪些')
    }

    const store = loadStore()
    const seen = new Set(store.bookmarks.map(b => normalizeUrl(b.url)))
    const report = []
    for (const src of sources) {
      const entries = readBookmarkFile(src.file)
      const stat = { source: `${src.browser}:${src.profile}`, file: src.file, added: 0, duplicate: 0, skipped: 0 }
      for (const entry of entries) {
        let key
        try {
          key = normalizeUrl(entry.url)
        } catch {
          stat.skipped++ // javascript:、chrome:// 等非网页书签
          continue
        }
        if (seen.has(key)) {
          stat.duplicate++
          continue
        }
        seen.add(key)
        stat.added++
        store.bookmarks.push(newBookmark({ ...entry, source: stat.source }))
      }
      report.push(stat)
    }
    if (!options['dry-run']) saveStore(store)
    if (options.json) return console.log(JSON.stringify({ dryRun: Boolean(options['dry-run']), sources: report }, null, 2))
    for (const r of report) console.log(`${r.source}：新增 ${r.added}，已存在 ${r.duplicate}，跳过非网页 ${r.skipped}`)
    console.log(options['dry-run'] ? '（试运行，未写入）' : `数据文件：${STORE_FILE}`)
  },

  export({ options }) {
    const format = options.format || 'md'
    const items = [...loadStore().bookmarks].sort(byNewest)
    let text
    if (format === 'md') text = exportMarkdown(items)
    else if (format === 'html') text = exportHtml(items)
    else if (format === 'json') text = `${JSON.stringify(items, null, 2)}\n`
    else throw new UserError(`不支持的导出格式：${format}，可选 md、html、json`)
    if (!options.out) return process.stdout.write(text)
    mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true })
    writeFileSync(options.out, text)
    console.log(`已导出 ${items.length} 条到 ${path.resolve(options.out)}`)
  },

  view({ options }) {
    const store = loadStore()
    const out = path.resolve(options.out || path.join(path.dirname(STORE_FILE), 'view.html'))
    mkdirSync(path.dirname(out), { recursive: true })
    writeFileSync(out, renderView(store))
    if (!options['no-open']) openInBrowser(out)
    if (options.json) return console.log(JSON.stringify({ status: 'generated', file: out, total: store.bookmarks.length, opened: !options['no-open'] }, null, 2))
    console.log(`已生成可视化页面（${store.bookmarks.length} 条）：${out}`)
    if (!options['no-open']) console.log('已用默认浏览器打开；没有弹出时手动双击上面的文件')
  },
}

async function main() {
  const [name, ...rest] = process.argv.slice(2)
  if (!name || name === 'help' || name === '--help') return console.log(USAGE)
  const command = commands[name]
  if (!command) throw new UserError(`未知命令：${name}\n\n${USAGE}`)
  await command(parseArgs(rest))
}

main().catch(error => {
  if (error instanceof UserError) {
    console.error(error.message)
    process.exit(2)
  }
  console.error(error)
  process.exit(1)
})
