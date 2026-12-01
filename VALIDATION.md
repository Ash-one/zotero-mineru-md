# 0.4.0 离线验证（2026-12-02）

在 Zotero 10.0.9 的无窗口独立配置和临时文献库中，使用回环 HTTP 服务模拟 MinerU v4。

- 打开插件的原生设置页，验证 Word 和 LaTeX 默认关闭、可以分别或同时选择。切换到本地模式会隐藏云端格式，切回云端会保留选择。转换完成后，设置页显示全部三篇结果。
- 选中三个不同文献条目下的同名合成 PDF，客户端并发设为 1。模拟服务收到 1 次地址申请、3 次文件上传和 2 次批次状态查询，按与提交相反的顺序返回结果。每个条目都保留了原 PDF，并新增 HTML、DOCX、LaTeX 项目 ZIP 和勾选的完整解析 ZIP。DOCX 文件及 LaTeX 项目中的 .tex 和图片资源可从各自的存储附件读取。
- 回调使用本批随机 seed 和合成 UID。请求经过 Zotero 自身的 HTTP 端点，错误签名返回 403，合法通知及其重发均返回 200。通报后插件提前复查了认证 API，三篇只导入一次。
- 六组 Node 离线回归覆盖四种格式组合、部分失败后仅补存缺失附件、回调验签和降级、200 份可处理文件分成 4 组、并发限制、取消、传输和解压。Chromium 浏览器自检通过 33 项断言。

本次验收仅使用合成文件和本机回环连接。未部署公网代理，未调用真实 MinerU 云端。

# 0.3.0 离线验证（2026-12-02）

- `node scripts/check-queue.js` 覆盖批处理中切换模式、主机与 Token，确认后每个任务继续使用同一配置。模拟禁用插件后不再启动下一篇，取消发生在导入前时文献库不会新增附件。
- 同一脚本还模拟了磁盘空间不足导致的 ZIP 导入失败。连续两次点击补存后，最终只有一份 HTML 和一份 ZIP，解析只执行一次。
- `node scripts/check-transfer.js` 覆盖每个文件的 OCR 参数、主机校验、文件上传、分块下载、超过大小限制和取消时的临时文件清理，以及包含中文的 CLI 参数。
- `node scripts/check-extraction.js` 覆盖 ZIP 嵌套目录和不安全路径。插件 JS 已通过语法检查，设置页 XHTML 已通过 XML 解析。
- 设置页使用模拟队列检查了空状态、阶段更新、失败详情、补存按钮和关闭后重开的行为。打包脚本已生成 0.3.0 的 XPI 和配套更新清单。
- 本轮未启动原生 Zotero 进行交互验收，也未执行真实 MinerU 推理或上传 PDF 到云端。下方 0.2.4 的原生验证属于历史记录。

## 0.2.4 验证记录（2026-11-12）

### 已通过

- 0.2.4 并发调度：12 个任务验证默认并发 3、设置并发 1/5、上限 10、本地模式串行、重复选择去重、运行中重复点击、单篇失败后继续及全部任务完成后释放 busy。检查脚本为 `scripts/check-queue.js`。
- 本轮通过 JS 语法、设置 XML、解压回归和 XPI 校验；未提交真实云端并发任务，服务端限流及吞吐未验证。

- 0.2.3 ZIP 开关：即使旧版 `attachMarkdown=true`，默认仍只附加 HTML；勾选新 `attachZip` 后才附加 HTML 和 ZIP。已用隔离模拟调用验证，并通过语法及 XPI 校验。

- 使用本次失败的真实 MinerU 缓存结果包，在 Zotero 10.0.8 的独立资料库复现原 `nsIFile.normalize` 错误；修复后全部解压成功。原生 HTML 保留全部 6 张内嵌图片，Markdown 相对图片也全部内嵌成功。
- 完整 `convertAttachment` 流程从缓存包生成并保存 HTML 和 ZIP，验证父条目关联，以及成功和失败两种情况的 `conversion.log`。未发起云端请求，未改动主文献库。
- 嵌套条目无显式目录记录的 ZIP 解压成功；拒绝三类危险路径。新增 `scripts/check-extraction.js` 覆盖新文件、隐式父目录、路径穿越和符号链接父目录。

- Zotero 10.0.8 原生加载（独立临时资料库）：插件启动、两个菜单分别成功注册、设置页注册及 XUL 解析、Marked 渲染、图片 Base64 内嵌、HTML 附件存储及父条目关联均已通过。临时实例已退出；未修改主资料库或已安装插件。
- 修复安装根因：Zotero 强制校验 `applications.zotero.update_url`，0.2.0 删除了此必填字段。0.2.1 恢复旧版字段，新增 manifest/XPI 检查并接入打包流程。

- `node --check bootstrap.js` 和 `node --check prefs/prefs.js`。
- Marked 的独立 CommonJS 上下文加载与标题渲染检查。
- Chromium 运行 `scripts/self-check.html`：32 项断言，包括 Markdown / HTML 图片内嵌、表格及 MathML 保留、脚本与危险属性移除、图片缺失和越界、data URI、重复图片、API HTML 请求、任务匹配与超时、附件父条目及 MIME、旧配置迁移、Zotero 10 菜单上下文、ZIP 路径及符号链接和大小检查。
- 浏览器设置页预览：远程/本地切换、自动保存、深浅色外观。
- XPI 打包及 `unzip -t` 完整性检查。

### 当时未完成的验证

- 未调用真实 MinerU 云端 API，也未运行真实本地 MinerU 解析。API 参数依据官方文档，命令与附件流程经过模拟验证。
- 原生 Zotero 设置页的外观仍需安装后确认；浏览器预览使用同一 XHTML 内容、CSS 和设置脚本。
- SVG 和外部 URL 图片暂不支持，遇到这些资源会报错。Markdown 回退保留 LaTeX 源码，不执行远程公式脚本。

### 依据

- https://www.zotero.org/support/dev/zotero_10_for_developers
- 本机 Zotero 10.0.8 `omni.ja` 中的 MenuManager、PreferencePanes、Attachments、Prefs 接口。
- https://mineru.net/doc/docs/
- https://github.com/opendatalab/MinerU/blob/master/docs/en/usage/cli_tools.md
