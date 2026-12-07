# MinerU Reader

MinerU Reader 为 Zotero 9–10 中的 PDF 生成可离线阅读的 HTML。插件将图片嵌入同一个 HTML 文件，再把它作为存储附件添加到原文献下。你可以选择 MinerU 云端 API，或使用已在本机安装的 MinerU CLI。

## 安装与使用

1. [下载最新的 zotero-mineru-md.xpi](https://github.com/Ash-one/zotero-mineru-md/releases/latest/download/zotero-mineru-md.xpi)。在 Zotero 的「工具 → 插件」中打开齿轮菜单，选择「从文件安装插件」，载入下载的文件。0.2.4 及更早版本需手动覆盖一次；0.3.0 起可通过 Zotero 的自动更新获取后续兼容版本。
2. 打开「设置 → MinerU Reader」，选择云端或本地。云端模式需要 [MinerU API Token](https://mineru.net/apiManage)，填写时省略 `Bearer` 前缀。本地模式需要先安装 MinerU 和模型。
3. 选中文献或 PDF 附件，右键选择「用 MinerU 生成阅读版 HTML」。也可以从工具菜单启动。云端模式每批会显示文件数和服务地址，确认后开始上传。
4. 转换完成后，在原文献下打开「文献标题 · MinerU HTML」。独立 PDF 的转换结果保存为同一文献库中的独立附件。原始 PDF 保留。

可以一次选中多篇文献。选中文献会处理其首个本地 PDF；要指定附件，可以直接选中该 PDF。同一批次内重复选择会自动合并。

## 批次与队列

在插件设置的「转换队列」中可查看本批的文献、处理阶段和单篇失败原因。使用云端时，插件同时上传、下载或保存的文件默认最多 3 篇，可设为 1–10 篇。MinerU 自行调度已上传文件的解析。本地 CLI 逐篇运行。单篇失败后，队列会继续处理其余文件。

每批开始时固定转换设置，包括运行方式、服务地址、Token、解析参数和输出目录。途中切换云端或本地模式、更换 Token 等改动均从下一批生效。禁用插件或退出 Zotero 会停止派发新任务及发起后续附件导入。已提交的云端计算或本地 CLI 启动的子进程仍可能继续运行。

设置页会按格式列出未保存的附件和原因。当前批次结束后，对已返回但导入失败的文件，点击「补存」即可从本机结果重试。若只有解析 ZIP 保存失败，按钮显示「补存 ZIP」。每次只重试尚未保存的附件。服务未生成的格式会单独标明。队列和补存入口只保存在内存中，启动新批次、禁用插件或重启 Zotero 会清除上一批记录。磁盘上的结果可在解析目录中找到。

## 云端 API 与文献隐私

默认服务为 `https://mineru.net`。插件把 PDF 文件名和解析参数发给配置的服务，再将 PDF 传到该服务返回的上传地址。API Token 保存在 Zotero 的普通首选项中，设置页默认遮蔽。网络服务使用 HTTPS，本机回环地址可用 HTTP。

插件按 [MinerU 接口文档](https://mineru.net/apiManage/docs) 每组最多为 50 篇 PDF 申请上传地址。例如，200 篇自动分成 4 组。插件跳过不可读或无附件写入权限的文件，按选择顺序分配上传地址。同一轮查询由组内文件共享，用独立的 `data_id` 关联各篇结果，同名 PDF 也能区分。设置中可以选择模型、文档语言、公式和表格识别、查询间隔与次数。云端的配额与排队时间由服务提供方决定。

在「设置 → MinerU Reader → 云端 → 导出格式」中，可分别勾选 Word 和 LaTeX，默认只生成 HTML。所有勾选格式随同一次解析提交。Word 作为可编辑的 `.docx` 附件保存。LaTeX 以项目 ZIP 保存，解压整个项目后即可从 `.tex` 所在目录编辑或编译，图片和模板依赖保留结果包内的相对路径。这两个选项独立于「同时附加 ZIP」，后者用于保存完整解析包。[MinerU 云端格式说明](https://mineru.net/doc/docs/) · [官方 SDK 的 ZIP 读取逻辑](https://github.com/opendatalab/MinerU-Ecosystem/blob/main/sdk/go/zip.go)

### 已签名的回调通知（可选）

默认按设置的间隔查询 MinerU。若已有自己的公网 HTTPS 反向代理，可在云端设置的「回调通知」中启用通知，填写公开回调 URL 和 MinerU 个人中心的用户 UID。seed 留空时，插件为每次向云端申请上传地址生成独立随机值。也可以填写最多 64 位的英文字母、数字和下划线作为 seed。手填值保存在 Zotero 普通首选项中。

配置代理时，仅转发该公开路径的 JSON POST 请求到 `http://127.0.0.1:23119/mineru-reader/callback`（使用 Zotero 实际的本机 HTTP 端口）。上游 Host 应为 `127.0.0.1:23119`。转发时保留 UTF-8 JSON 请求体，并发送按字节计算的 `Content-Length`。建议将代理接收的正文限制为 1 MiB。Zotero 保持监听本机回环地址，其他 Zotero 接口保持仅本地可见。

每批上传前会显示回调目的地。MinerU 会将文献文件名、状态和可能包含的临时结果下载链接发往该地址。插件按 `SHA256(UID + seed + 原始 content 字符串)` 验签，并核对当前批次和文件 ID。合法通知会提前触发一次带 Token 的状态查询，相同通知再次送达时仍返回成功，只触发一次刷新。下载与导入始终采用状态查询返回的结果。代理离线、通知丢失或延迟时，正常的定时查询会继续。取消勾选会立即关闭本机回调端点，已经提交至云端的任务仍可能向原地址重试。[MinerU 回调协议](https://mineru.net/doc/docs/index_en/)

## 本地 CLI

填写 `mineru`、`mineru-kit` 或可执行文件的绝对路径。若 Zotero 找不到终端里已安装的命令，使用安装环境中的绝对路径。

- MinerU 2/3 使用 `mineru -p PDF -o DIR -b BACKEND -l LANGUAGE`，语言为空时省略 `-l`。
- MinerU 4 使用同一安装目录的 `mineru-kit parse PDF --tier standard --format zip -o RESULT.zip`，语言与后端由当前 MinerU 版本管理。
- 「额外 CLI 参数」直接传给本地 shell，只填写你信任的参数，并确认选项与本机安装版本相符。

## 附件、同步与日志

- HTML 作为存储附件导入 Zotero，可随已配置的 Zotero Storage 或 WebDAV 同步。开启「同时附加 ZIP」还会将本批的解析包附加到文献。
- 新附件默认使用论文标题命名，例如 `论文标题.html`、`论文标题.docx`、`论文标题 - MinerU.zip` 和 `论文标题 - LaTeX.zip`。缺少标题时使用原 PDF 文件名。独立 PDF 若有自定义附件标题，则优先使用该标题。
- 解析目录默认为 Zotero 数据目录下的 `mineru-md-output/<libraryID>-<attachmentKey>-<timestamp>/`，可在设置中更改。每次转换创建独立目录，保留结果和 `conversion.log`。云端返回的结果包即使未勾选附加 ZIP 也会保存在此。
- 插件优先使用解析包中的 HTML。有 Markdown 时可用内置的 Marked 回退渲染。导出的 HTML 使用插件样式，保留原生 MathML，移除源文档中的脚本与事件属性。Markdown 中依赖脚本渲染的 LaTeX 保留源码。
- 支持 PNG、JPEG、GIF、WebP、BMP、AVIF 文件及对应的 Base64 图片。缺失图片、外部图片 URL 和 SVG 会让该篇转换报错。

## 从旧版升级

插件沿用 ID `zotero-mineru-md@example.com`。0.2.4 及更早版本使用占位更新地址，请手动覆盖安装一次。0.1.x 的旧前缀首选项会迁移，已有的新设置优先。ZIP 附件默认关闭，可在设置中单独开启。

## 构建与发布

从项目根目录运行：

```bash
bash scripts/build-xpi.sh
```

需要 Bash、Info-ZIP 的 `zip` 和 Python 3。构建脚本在项目根目录写出 `zotero-mineru-md.xpi` 与 `updates.json`。更新清单中的版本、兼容范围和安装包 SHA-256 来自本次构建。

发布者在 GitHub 创建与版本一致的标签（本版为 `v0.4.1`），将这两个文件上传到同一个正式 Release，并将它设为 Latest。插件读取[公开更新清单](https://github.com/Ash-one/zotero-mineru-md/releases/latest/download/updates.json)，从清单指定的版本地址下载 XPI。

离线检查可运行 `node scripts/check-queue.js`、`node scripts/check-formats.js`、`node scripts/check-callback.js`、`node scripts/check-batch.js`、`node scripts/check-transfer.js`、`node scripts/check-extraction.js`。要运行浏览器自检，可从项目根目录执行 `python3 -m http.server 8765 --bind 127.0.0.1`，打开 `http://127.0.0.1:8765/scripts/self-check.html`。这些检查使用模拟服务或本地数据。真实环境验证记录见 [VALIDATION.md](VALIDATION.md)。

## 许可证

MinerU Reader 按 **GPL-3.0-only**（GNU 通用公共许可证第 3 版）发布。第三方库 Marked 15.0.12 保留随附的许可与版权声明。[项目许可证](LICENSE) · [Marked 许可](vendor/marked-LICENSE.md)

开发参考：[Zotero 10 插件开发说明](https://www.zotero.org/support/dev/zotero_10_for_developers) · [MinerU 云端 API](https://mineru.net/doc/docs/) · [MinerU CLI](https://github.com/opendatalab/MinerU/blob/master/docs/en/usage/cli_tools.md)

## 版本记录

- **0.2.1** 恢复 Zotero 要求的 `update_url`，修正 MenuManager 菜单注册格式，并在打包时检查清单字段。在独立资料库的 Zotero 10.0.8 中验证了插件加载、菜单、设置页 XUL 解析和图片内嵌的 HTML 附件保存。
- **0.2.2** 修正 macOS 在解压目标尚未创建时触发的 `NS_ERROR_FILE_NOT_FOUND`。解压时逐层创建目录、检查符号链接和大小限制，并为每篇转换写入阶段日志。已用真实 MinerU 结果包在 Zotero 10.0.8 验证解压、HTML 和 Markdown 图片内嵌、HTML 与 ZIP 附件保存。
- **0.2.3** 将附加 ZIP 改为独立的 `attachZip` 选项。默认只附加 HTML，旧 `attachMarkdown` 设置不启用 ZIP。已用模拟调用验证两种保存方式。
- **0.2.4** 引入云端并发队列，默认并发 3、上限 10，本地 CLI 保持串行。离线检查用 12 个任务覆盖并发限制、去重和失败后继续；真实云端吞吐量受账号配额与服务端队列影响。
- **0.3.0** 在设置页显示队列和逐篇结果，固定每批转换设置，支持单独补存 ZIP，退出或禁用插件时停止本机任务。改进传输限制与每文件 OCR 参数，并加入面向 GitHub Releases 的安装包和更新清单。
- **0.4.0** 云端设置新增 Word 和 LaTeX 格式复选框、签名回调选项。多篇文献按每组最多 50 篇申请上传地址，并共享状态查询。
- **0.4.1** 新保存的 HTML 和 Word 附件默认以论文标题命名。完整解析包和 LaTeX 项目分别使用 `论文标题 - MinerU.zip` 和 `论文标题 - LaTeX.zip`，方便在 Zotero 外区分。补存附件也使用同一命名规则，已有附件保留原名。
