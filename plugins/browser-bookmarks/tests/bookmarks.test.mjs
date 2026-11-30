/**
 * bookmarks.mjs 的命令行测试。
 *
 * 每个用例在临时目录里用 BROWSER_BOOKMARKS_FILE 指定独立的数据文件，
 * 用 HOME 指向临时目录来模拟本机浏览器目录；添加收藏一律带 --title 或 --no-fetch，不联网。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../skills/bookmarks/scripts/bookmarks.mjs')

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'bookmarks-test-'))
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, LOCALAPPDATA: path.join(dir, 'AppData', 'Local'), XDG_CONFIG_HOME: '', BROWSER_BOOKMARKS_FILE: path.join(dir, 'data', 'bookmarks.json') }
  const run = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { env, encoding: 'utf8' })
    return { code: r.status, out: r.stdout, err: r.stderr, json: () => JSON.parse(r.stdout) }
  }
  return { dir, env, run }
}

/** 生成一份最小的 Chromium Bookmarks 文件。 */
function chromeBookmarks() {
  return {
    roots: {
      bookmark_bar: {
        type: 'folder',
        name: 'Bookmarks bar',
        children: [
          { type: 'url', name: 'Node.js', url: 'https://nodejs.org/', date_added: '13300000000000000' },
          {
            type: 'folder',
            name: '前端',
            children: [
              { type: 'url', name: 'MDN', url: 'https://developer.mozilla.org/zh-CN/' },
              { type: 'url', name: '书签脚本', url: 'javascript:alert(1)' },
            ],
          },
        ],
      },
      other: { type: 'folder', name: 'Other', children: [{ type: 'url', name: 'Node 重复', url: 'https://nodejs.org/?utm_source=x' }] },
      synced: { type: 'folder', name: 'Mobile', children: [] },
    },
  }
}

function chromeProfileDir(home) {
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Google', 'Chrome')
  if (process.platform === 'win32') return path.join(home, 'AppData', 'Local', 'Google', 'Chrome', 'User Data')
  return path.join(home, '.config', 'google-chrome')
}

test('添加、去重、列出、搜索', () => {
  const { run } = setup()
  const added = run('add', 'https://Example.com/docs/', '--title', '示例文档', '--tags', 'docs,参考', '--json')
  assert.equal(added.code, 0, added.err)
  const { bookmark } = added.json()
  assert.equal(bookmark.title, '示例文档')
  assert.deepEqual(bookmark.tags, ['docs', '参考'])
  assert.match(bookmark.id, /^[0-9a-f]{8}$/)

  const dup = run('add', 'https://example.com/docs?utm_source=newsletter', '--no-fetch', '--json')
  assert.equal(dup.json().status, 'exists')

  run('add', 'https://rust-lang.org', '--no-fetch', '--tags', 'rust')
  const list = run('list', '--json').json()
  assert.equal(list.total, 2)
  assert.equal(list.items.find(b => b.url.includes('rust')).title, 'rust-lang.org', '没有标题且不联网时用域名')

  assert.equal(run('list', '--tag', 'rust', '--json').json().total, 1)
  assert.equal(run('search', '示例', 'docs', '--json').json().total, 1)
  assert.equal(run('search', '示例', 'rust', '--json').json().total, 0, '多个关键词须同时命中')
  assert.match(run('search', '不存在').out, /没有找到/)
})

test('修改与删除按编号前缀或网址定位', () => {
  const { run } = setup()
  const { bookmark } = run('add', 'https://a.example/', '--title', 'A', '--tags', 'x', '--json').json()
  run('add', 'https://b.example/', '--title', 'B', '--no-fetch')

  const updated = run('update', bookmark.id.slice(0, 4), '--note', '常用', '--add-tags', 'y', '--remove-tags', 'x', '--folder', '工具', '--json').json().bookmark
  assert.equal(updated.note, '常用')
  assert.deepEqual(updated.tags, ['y'])
  assert.equal(updated.folder, '工具')

  assert.equal(run('update', bookmark.id).code, 2, '没有要改的内容时报错')
  assert.equal(run('remove', 'ffffffff').code, 2)

  const removed = run('remove', 'https://b.example', '--json').json()
  assert.equal(removed.items.length, 1)
  assert.equal(run('list', '--json').json().total, 1)
  assert.deepEqual(run('tags', '--json').json(), [{ tag: 'y', count: 1 }])
})

test('拒绝无效网址与非 http 网址', () => {
  const { run } = setup()
  assert.equal(run('add', 'not a url').code, 2)
  const r = run('add', 'ftp://example.com/file')
  assert.equal(r.code, 2)
  assert.match(r.err, /只支持 http\/https/)
})

test('从浏览器目录导入：识别 profile、保留文件夹、去重、跳过非网页书签、不改浏览器文件', () => {
  const { dir, run } = setup()
  const root = chromeProfileDir(dir)
  mkdirSync(path.join(root, 'Profile 1'), { recursive: true })
  const file = path.join(root, 'Profile 1', 'Bookmarks')
  const original = JSON.stringify(chromeBookmarks())
  writeFileSync(file, original)
  writeFileSync(path.join(root, 'Local State'), JSON.stringify({ profile: { info_cache: { 'Profile 1': { name: '工作' } } } }))

  const browsers = run('browsers', '--json').json()
  assert.equal(browsers.length, 1)
  assert.equal(browsers[0].profileName, '工作')

  const dry = run('import', '--browser', 'chrome', '--dry-run', '--json').json()
  assert.equal(dry.sources[0].added, 2)
  assert.equal(run('list', '--json').json().total, 0, '试运行不写入')

  const real = run('import', '--browser', 'chrome', '--profile', '工作', '--json').json().sources[0]
  assert.deepEqual([real.added, real.duplicate, real.skipped], [2, 1, 1])

  const items = run('list', '--source', 'chrome', '--json').json().items
  const mdn = items.find(b => b.title === 'MDN')
  assert.equal(mdn.folder, '书签栏/前端')
  assert.equal(mdn.source, 'chrome:Profile 1')
  assert.equal(items.find(b => b.title === 'Node.js').addedAt, '2022-06-18T04:26:40.000Z', 'date_added 换算为 ISO 时间')

  const again = run('import', '--json').json().sources[0]
  assert.equal(again.added, 0, '再次导入不会重复')
  assert.equal(readFileSync(file, 'utf8'), original, '浏览器书签文件未被修改')

  assert.equal(run('import', '--browser', 'safari').code, 2)
  assert.equal(run('import', '--browser', 'edge').code, 2, '没有该浏览器时报错')
})

test('导入指定书签文件', () => {
  const { dir, run } = setup()
  const file = path.join(dir, 'export', 'Bookmarks')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(chromeBookmarks()))
  const r = run('import', '--file', file, '--json').json()
  assert.equal(r.sources[0].added, 2)
})

test('导出 Markdown、HTML、JSON', () => {
  const { dir, run } = setup()
  run('add', 'https://a.example/', '--title', 'A <&> "引号"', '--tags', 't1', '--folder', '技术/前端', '--note', '说明')
  run('add', 'https://b.example/', '--title', 'B', '--no-fetch')

  const md = run('export').out
  assert.match(md, /## 技术\/前端/)
  assert.match(md, /- \[A <&> "引号"\]\(https:\/\/a\.example\/\) `#t1` —— 说明/)
  assert.match(md, /## 未分类/)

  const html = run('export', '--format', 'html').out
  assert.match(html, /^<!DOCTYPE NETSCAPE-Bookmark-file-1>/)
  assert.match(html, /<H3>技术<\/H3>[\s\S]*<H3>前端<\/H3>/)
  assert.match(html, /TAGS="t1">A &lt;&amp;&gt; &quot;引号&quot;<\/A>/)

  const out = path.join(dir, 'out', 'all.json')
  assert.equal(run('export', '--format', 'json', '--out', out).code, 0)
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).length, 2)
  assert.equal(run('export', '--format', 'xml').code, 2)
})

test('数据文件损坏时报错且不覆盖', () => {
  const { env, run } = setup()
  mkdirSync(path.dirname(env.BROWSER_BOOKMARKS_FILE), { recursive: true })
  writeFileSync(env.BROWSER_BOOKMARKS_FILE, '{坏数据')
  const r = run('add', 'https://a.example/', '--title', 'A')
  assert.equal(r.code, 2)
  assert.match(r.err, /无法解析/)
  assert.equal(readFileSync(env.BROWSER_BOOKMARKS_FILE, 'utf8'), '{坏数据')
  assert.ok(existsSync(env.BROWSER_BOOKMARKS_FILE))
})

test('生成可视化页面：内嵌全部收藏，标题里的 </script> 不会破坏页面', () => {
  const { dir, env, run } = setup()
  run('add', 'https://a.example/', '--title', '危险</script><script>alert(1)</script>', '--tags', 't1', '--folder', '技术/前端')
  run('add', 'https://b.example/', '--title', 'B', '--no-fetch')

  const r = run('view', '--no-open', '--json')
  assert.equal(r.code, 0, r.err)
  const { file, total, opened } = r.json()
  assert.equal(file, path.join(path.dirname(env.BROWSER_BOOKMARKS_FILE), 'view.html'), '默认放在数据文件旁边')
  assert.equal([total, opened].join(), '2,false')

  const html = readFileSync(file, 'utf8')
  assert.doesNotMatch(html, /__BOOKMARK_DATA__/)
  assert.doesNotMatch(html, /<script>alert/)
  const block = html.match(/<script type="application\/json" id="bookmark-data">([\s\S]*?)<\/script>/)[1]
  const data = JSON.parse(block)
  assert.equal(data.bookmarks.length, 2)
  assert.equal(data.bookmarks.find(b => b.url === 'https://a.example/').title, '危险</script><script>alert(1)</script>')

  const out = path.join(dir, 'custom', 'page.html')
  assert.match(run('view', '--no-open', '--out', out).out, /已生成可视化页面（2 条）/)
  assert.ok(existsSync(out))
})

test('导入浏览器导出的 HTML 书签：文件夹层级、书签栏统一命名、实体解码、标签与备注、与本插件导出互通', () => {
  const { dir, run } = setup()
  const file = path.join(dir, 'favorites_export.html')
  writeFileSync(file, [
    '<!DOCTYPE NETSCAPE-Bookmark-file-1>',
    '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
    '<TITLE>Bookmarks</TITLE>',
    '<H1>Bookmarks</H1>',
    '<DL><p>',
    '    <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">收藏夹栏</H3>',
    '    <DL><p>',
    '        <DT><A HREF="https://a.example/?x=1&amp;y=2" ADD_DATE="1600000000" ICON="data:image/png;base64,AAAA">A &amp; B</A>',
    '        <DT><H3>学习</H3>',
    '        <DL><p>',
    '            <DT><A HREF="https://b.example/" TAGS="t1,t2">B</A>',
    '            <DD>备注 &lt;重要&gt;',
    '            <DT><A HREF="javascript:void(0)">脚本</A>',
    '        </DL><p>',
    '        <DT><A HREF="https://c.example/">C</A>',
    '    </DL><p>',
    '    <DT><A HREF="https://d.example/">顶层</A>',
    '</DL><p>',
  ].join('\r\n'))

  const dry = run('import', '--file', file, '--dry-run', '--json').json().sources[0]
  assert.deepEqual([dry.source, dry.added, dry.skipped], ['file:favorites_export.html', 4, 1])

  run('import', '--file', file)
  const items = run('list', '--json').json().items
  const by = title => items.find(b => b.title === title)
  assert.equal(by('A & B').url, 'https://a.example/?x=1&y=2')
  assert.equal(by('A & B').folder, '书签栏', 'Edge 的收藏夹栏统一记为书签栏')
  assert.equal(by('A & B').addedAt, '2020-09-13T12:26:40.000Z')
  assert.equal(by('B').folder, '书签栏/学习')
  assert.deepEqual(by('B').tags, ['t1', 't2'])
  assert.equal(by('B').note, '备注 <重要>')
  assert.equal(by('C').folder, '书签栏', '子文件夹结束后回到上一级')
  assert.equal(by('顶层').folder, '')

  // 本插件导出的 HTML 再导入到另一份数据里，内容不丢
  const exported = path.join(dir, 'round.html')
  run('export', '--format', 'html', '--out', exported)
  const other = setup()
  other.run('import', '--file', exported)
  const back = other.run('list', '--json').json().items
  assert.equal(back.length, 4)
  assert.deepEqual(back.find(b => b.title === 'B'), { ...back.find(b => b.title === 'B'), folder: '书签栏/学习', tags: ['t1', 't2'], note: '备注 <重要>' })

  const bad = path.join(dir, 'notes.txt')
  writeFileSync(bad, 'just text')
  const r = run('import', '--file', bad)
  assert.equal(r.code, 2)
  assert.match(r.err, /无法识别的书签文件格式/)
})
