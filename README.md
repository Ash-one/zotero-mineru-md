# MinerU Reader

Zotero 9–10 插件。选中文献或 PDF 附件，通过 MinerU 解析 PDF，生成图片内嵌的单文件 HTML，并作为存储附件添加到原文献条目下。保留原始 PDF。

## 安装与使用

1. 在 Zotero「工具 → 插件」中，通过齿轮菜单「从文件安装插件」选择 `zotero-mineru-md.xpi`，可覆盖升级 0.1.x。
2. 在设置中打开 **MinerU Reader**，选择运行方式。
3. 云端模式填写 [MinerU API Token](https://mineru.net/apiManage)，无需 `Bearer` 前缀。转换时会把 PDF 上传到配置的服务，每批上传前显示确认。
4. 选中带本地 PDF 的文献，或直接选中 PDF，右键选择「用 MinerU 生成阅读版 HTML」。也可从工具菜单启动。
5. 转换成功后，原文献下出现 `文献标题 · MinerU HTML`。HTML 中的图片使用 data URI，文件复制到其他设备后仍可离线查看。

可批量选择。每个文献默认处理找到的第一个本地 PDF；需要指定某个附件时直接选择该 PDF。重复选择同一 PDF 会合并为一次任务。单篇失败后继续处理其他条目，结束时列出失败原因。独立 PDF 没有父文献时，HTML 作为同库独立附件保存。

## 输出与同步

- **HTML 始终作为存储附件导入 Zotero**，可随 Zotero 的附件同步。文件同步仍需用户配置 Zotero Storage / WebDAV。
- 可选「同时附加 ZIP（Markdown + 图片，默认关闭）」，保存完整解析包，避免只复制 `.md` 导致图片丢失。
- 默认解析结果保存于 Zotero 数据目录的 `mineru-md-output/<libraryID>-<attachmentKey>-<timestamp>/`。可在设置中指定其他目录，每次运行独立保存，不覆盖历史结果。
- HTML 的字体、表格、图片自适应屏幕，并支持深浅色和打印。为保证离线性，移除源 HTML 的脚本、样式和事件属性，使用插件自己的阅读样式。
- 图片支持 PNG、JPEG、GIF、WebP、BMP、AVIF 和相应的 Base64 data URI。缺失图片、外部图片 URL、SVG 图片会明确报错；不会生成已知断图的 HTML，也不会为嵌图额外访问外部地址。
- 原生 HTML 中的 MathML 会保留。源结果依赖 JavaScript 的公式渲染在离线附件中不执行；Markdown 回退的 LaTeX 保留源码。

## 运行方式

### 云端 API（默认）

`POST /api/v4/file-urls/batch` 请求 `extra_formats: ["html"]`，上传选中 PDF，按 `data_id` 轮询对应结果，下载并完整展开结果 ZIP。优先使用其中的 HTML，若服务只返回 Markdown，则使用随插件打包的 Marked 渲染，再内嵌本次解析目录内的图片。

高级选项包括 OCR、公式和表格识别、文档语言、轮询间隔、最多查询次数。Token 以 Zotero 普通首选项存储；设置界面默认遮蔽，插件不打印 Token。

### 本地 CLI

需自行安装 MinerU 及模型，命令路径可以填写 `mineru`、`mineru-kit` 或绝对路径。

- MinerU 2/3：保留原有 `mineru -p PDF -o DIR -b BACKEND -l LANGUAGE` 调用方式。
- MinerU 4：使用相同安装目录的 `mineru-kit parse PDF --tier standard --format zip -o RESULT.zip`，解析完整文档并保留图片。当前 4.x 默认语言/后端由 MinerU 管理。
- 「额外 CLI 参数」直接传给本地 shell，只填写你信任的参数；请确保参数与安装版本相符。
- 本地任务不会自动切换到云端或下载另一套 MinerU。

## 从 0.1.x 升级

插件 ID 保持 `zotero-mineru-md@example.com`，版本为 **0.2.4**。兼容范围为 `9.0` 至 `10.0.*`。

旧版误写在 `extensions.zotero.extensions.zotero-mineru-md.*` 下的用户配置，会迁移到正确前缀 `extensions.zotero-mineru-md.*`，已有正确设置优先。保留旧设置便于回退。ZIP 使用独立的 `attachZip` 开关，默认关闭，旧「添加 Markdown 附件」设置不会自动开启 ZIP。不修改已有文献、PDF 或历史转换附件。

## 打包与检查

```bash
node --check bootstrap.js
node --check prefs/prefs.js
bash scripts/build-xpi.sh
```

使用静态文件服务打开浏览器自检：

```bash
python3 -m http.server 8765 --bind 127.0.0.1
# 打开 http://127.0.0.1:8765/scripts/self-check.html
# PASS 表示检查通过；无真实 API 请求，无真实文献库写入。
```

`scripts/prefs-preview.html` 是使用模拟设置的浏览器预览，不修改 Zotero。正式 XPI 只包含运行所需文件，不包含检查脚本。

## 依赖与参考

- Marked 15.0.12（MIT）：`vendor/marked.js`、`vendor/marked-LICENSE.md`，用于 Markdown 回退渲染，随插件离线打包。
- [Zotero 10 开发者说明](https://www.zotero.org/support/dev/zotero_10_for_developers)
- [Zotero 插件开发](https://www.zotero.org/support/dev/client_coding/plugin_development)
- [MinerU 云端 API](https://mineru.net/doc/docs/)
- [MinerU CLI](https://github.com/opendatalab/MinerU/blob/master/docs/en/usage/cli_tools.md)

## 0.2.1 修复

恢复 Zotero 强制要求的 `applications.zotero.update_url`（沿用旧版占位地址，尚未配置实际更新服务）；修正 MenuManager 注册为 `menus` 数组格式，并检查注册返回值。打包时自动校验必填 manifest 字段，防止再次产出无法安装的包。已在独立资料库中的 Zotero 10.0.8 验证原生加载、菜单、设置页 XUL 解析及图片内嵌 HTML 存储附件。

## 0.2.2：解压修复与日志

修复 macOS 对尚未创建的解压目标调用 `nsIFile.normalize()` 引发的 `NS_ERROR_FILE_NOT_FOUND`。解压时逐层创建父目录并检查符号链接，保留路径穿越和大小限制。已使用真实 MinerU 结果 ZIP 在 Zotero 10.0.8 中验证解压、HTML/Markdown 图片内嵌及 HTML/ZIP 原条目附件保存。

每次转换会在 `mineru-md-output/<libraryID>-<attachmentKey>-<timestamp>/conversion.log` 保存阶段记录；失败时包含错误堆栈，不写入 API Token。也可在 Zotero「工具 → 开发者 → 错误控制台」查看插件通过 `Zotero.logError` 记录的错误。

解压回归检查：`node scripts/check-extraction.js`。

## 0.2.3：ZIP 独立选项

默认只将 HTML 附加到文献。需要 ZIP 时，在 MinerU Reader 设置中勾选「同时附加 ZIP（Markdown + 图片，默认关闭）」。新开关 `attachZip` 默认 `false`，与历史 `attachMarkdown` 设置独立。云端 API 下载的结果 ZIP 仍作为解析过程的缓存保留。

## 0.2.4：云端并发队列

可一次多选文献或 PDF。云端默认同时处理 3 个文件，设置中的「同时处理文件数」可调整为 1–10，其余任务显示「等待开始」，有空位后自动继续。每篇仍有独立上传任务、进度和日志；失败不会阻塞其他文件。本地 CLI 保持串行，避免同时加载多套本地模型。云端实际解析排队和账号配额由服务端决定。
