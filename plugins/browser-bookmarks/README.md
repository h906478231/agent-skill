# browser-bookmarks

Claude Code 插件：记录和管理收藏的网页。对 Claude 说「收藏这个网页」「找一下我收藏的 Rust 文章」「导入 Chrome 书签」即可，也可以用 `/browser-bookmarks:bookmarks` 直接调用。

## 能做什么

- 添加收藏：没给标题时自动抓取网页标题；同一网址只保留一条（忽略末尾斜杠和 `utm_*` 参数）。
- 列出、搜索：按标签、文件夹、来源筛选，多关键词同时匹配标题、网址、标签、文件夹、备注。
- 修改标题、备注、文件夹、标签，删除收藏。
- 从 Chrome、Edge、Brave、Vivaldi、Arc、Chromium 导入书签：自动找到全部 profile，保留原文件夹路径和收藏时间。
- 导入浏览器导出的 HTML 书签文件（Chrome、Edge、Firefox、Safari 都能导出），也能导入本插件导出的 HTML，标签和备注不丢。
- 导出为 Markdown、JSON，或浏览器可导入的 HTML（Netscape 书签格式，保留文件夹和标签）。
- 可视化查看：对 Claude 说「打开收藏页面」，生成一个独立的网页并在浏览器打开，可以搜索、按文件夹树和标签筛选、排序。页面只读，收藏变动后重新生成。

## 安装

```bash
claude plugin marketplace add /path/to/agent-skills
claude plugin install browser-bookmarks@tigger-agent-skills
```

需要 Node.js 18 以上。

## 数据与安全

- 收藏存在 `~/.claude/browser-bookmarks/bookmarks.json`，设置环境变量 `BROWSER_BOOKMARKS_FILE` 可以换位置。
- 只读取浏览器的 `Bookmarks` 文件，从不写入。要放回浏览器，导出 HTML 后在浏览器里导入。
- 导入只增加新网址，不会同步浏览器里后来的删除。
- 可视化页面不请求任何外部资源（不加载网站图标），收藏内容只存在本机文件里。
- 只有添加收藏且没给标题时才会联网（请求该网页本身，5 秒超时），加 `--no-fetch` 可关闭。

## 不支持

- Safari、Firefox 不能直接读取浏览器目录：先在浏览器里导出 HTML 书签，再用 `import --file` 导入。
- 失效链接检测、与浏览器双向同步。

## 直接用脚本

```bash
node skills/bookmarks/scripts/bookmarks.mjs help
```

## 测试

```bash
node --test plugins/browser-bookmarks/tests/bookmarks.test.mjs
```
