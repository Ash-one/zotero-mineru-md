var MinerUMarkdown = {
  id: "zotero-mineru-md@example.com",
  rootURI: "",
  registeredMenuIDs: [],

  async startup({ rootURI }) {
    this.rootURI = rootURI;
    this.migratePreferences();
    let scope = { module: { exports: {} }, exports: {} };
    Services.scriptloader.loadSubScript(rootURI + "vendor/marked.js", scope);
    this.renderer = { marked: scope.module.exports };
    await Zotero.PreferencePanes.register({
      pluginID: this.id,
      src: rootURI + "prefs/prefs.xhtml",
      scripts: [rootURI + "prefs/prefs.js"],
      stylesheets: [rootURI + "prefs/prefs.css"],
      label: "MinerU Reader",
      image: rootURI + "icon.svg",
      helpURL: "https://mineru.net/apiManage"
    });

    for (let win of Zotero.getMainWindows()) {
      this.onMainWindowLoad({ window: win });
    }
    this.registerMenus();
  },

  shutdown() {
    this.unregisterMenus();
  },

  onMainWindowLoad({ window }) {
    window.MozXULElement?.insertFTLIfNeeded("zotero-mineru-md.ftl");
    if (!Zotero.MenuManager) this.addLegacyMenus(window);
  },

  onMainWindowUnload({ window }) {
    window.document.querySelector('[href="zotero-mineru-md.ftl"]')?.remove();
  },

  registerMenus() {
    if (!Zotero.MenuManager) {
      for (let win of Zotero.getMainWindows()) {
        this.addLegacyMenus(win);
      }
      return;
    }

    let menus = [
      {
        menuID: "zotero-mineru-md-item-menu",
        target: "main/library/item",
        l10nID: "zotero-mineru-md-convert-menu",
      },
      {
        menuID: "zotero-mineru-md-tools-menu",
        target: "main/menubar/tools",
        l10nID: "zotero-mineru-md-tools-menu",
      }
    ];

    for (let menu of menus) {
      let registeredID = Zotero.MenuManager.registerMenu({
        pluginID: this.id,
        menuID: menu.menuID,
        target: menu.target,
        menus: [{
          menuType: "menuitem",
          l10nID: menu.l10nID,
          icon: this.rootURI + "icon.svg",
          onShowing: (event, context) => {
            context.setEnabled(!this.busy);
            if (menu.target === "main/library/item") {
              context.setVisible(context.items?.some(item => item.isRegularItem() ||
                (item.isAttachment() && item.attachmentContentType === "application/pdf")));
            }
          },
          onCommand: (event) => {
            this.convertSelected(event.view || Zotero.getMainWindow());
          }
        }]
      });
      if (!registeredID) throw new Error(`无法注册 MinerU 菜单：${menu.menuID}`);
      this.registeredMenuIDs.push(registeredID);
    }
  },

  unregisterMenus() {
    for (let menuID of this.registeredMenuIDs) {
      try {
        Zotero.MenuManager?.unregisterMenu(menuID);
      }
      catch (err) {
        Zotero.logError(err);
      }
    }
    this.registeredMenuIDs = [];

    for (let win of Zotero.getMainWindows()) {
      this.removeLegacyMenus(win);
    }
  },

  addLegacyMenus(win) {
    let doc = win.document;
    this.removeLegacyMenus(win);
    win.MozXULElement?.insertFTLIfNeeded("zotero-mineru-md.ftl");

    let itemPopup = doc.querySelector("#zotero-itemmenu");
    if (itemPopup) {
      let menuitem = doc.createXULElement("menuitem");
      menuitem.id = "zotero-mineru-md-item-menu-legacy";
      menuitem.dataset.l10nId = "zotero-mineru-md-convert-menu";
      menuitem.setAttribute("label", "用 MinerU 生成阅读版 HTML");
      menuitem.addEventListener("command", () => this.convertSelected(win));
      itemPopup.appendChild(menuitem);
    }

    let toolsPopup = doc.querySelector("#menu_ToolsPopup");
    if (toolsPopup) {
      let menuitem = doc.createXULElement("menuitem");
      menuitem.id = "zotero-mineru-md-tools-menu-legacy";
      menuitem.dataset.l10nId = "zotero-mineru-md-tools-menu";
      menuitem.setAttribute("label", "MinerU: 生成阅读版 HTML");
      menuitem.addEventListener("command", () => this.convertSelected(win));
      toolsPopup.appendChild(menuitem);
    }
  },

  removeLegacyMenus(win) {
    for (let id of ["zotero-mineru-md-item-menu-legacy", "zotero-mineru-md-tools-menu-legacy"]) {
      win.document.getElementById(id)?.remove();
    }
    win.document.querySelector('[href="zotero-mineru-md.ftl"]')?.remove();
  },

  migratePreferences() {
    // Earlier releases accidentally saved user values under Zotero's pref prefix twice.
    let branch = "extensions.zotero-mineru-md.";
    for (let legacy of Services.prefs.getChildList("extensions.zotero." + branch)) {
      let name = legacy.slice("extensions.zotero.".length);
      if (!Services.prefs.prefHasUserValue(name) && Services.prefs.prefHasUserValue(legacy)) {
        Zotero.Prefs.set(name, Zotero.Prefs.get(legacy, true), true);
      }
    }
  },

  async convertSelected(win) {
    if (this.busy) return;
    this.busy = true;
    let progress;
    try {
      let jobs = new Map();
      for (let item of win.ZoteroPane.getSelectedItems()) {
        let attachment = await this.getPDFAttachment(item);
        if (attachment) jobs.set(attachment.id, { item, attachment });
      }
      if (!jobs.size) {
        this.alert(win, "MinerU Reader", "请选择带有本地 PDF 的文献条目或 PDF 附件。");
        return;
      }
      if ((Zotero.Prefs.get("extensions.zotero-mineru-md.mode", true) || "remote") === "remote" &&
          !Services.prompt.confirm(win, "上传 PDF 到 MinerU",
            `将向配置的 MinerU 服务上传 ${jobs.size} 个 PDF 进行解析，生成的 HTML 将保存到原文献条目下。是否继续？`)) return;

      progress = new Zotero.ProgressWindow({ window: win, closeOnClick: false });
      progress.changeHeadline("MinerU · 生成阅读版 HTML");
      progress.show();
      let completed = 0;
      let failures = [];
      let queue = [...jobs.values()].map(job => ({
        ...job,
        row: new progress.ItemProgress("attachment", `${job.attachment.getField("title")} · 等待开始`)
      }));
      let remote = (Zotero.Prefs.get("extensions.zotero-mineru-md.mode", true) || "remote") === "remote";
      let configured = Math.trunc(Number(Zotero.Prefs.get("extensions.zotero-mineru-md.concurrency", true))) || 3;
      let concurrency = remote ? Math.max(1, Math.min(10, configured)) : 1;
      let runJob = async ({ item, attachment, row }) => {
        let update = text => row.setText(`${attachment.getField("title")} · ${text}`);
        try {
          let library = Zotero.Libraries.get(attachment.libraryID);
          if (!library.editable || !library.filesEditable) throw new Error("当前文献库没有添加附件的权限。");
          await this.convertAttachment(win, item, attachment, update);
          completed++;
          row.setProgress(100);
          update("已保存");
        }
        catch (err) {
          Zotero.logError(err);
          row.setError();
          update("失败");
          failures.push(`${attachment.getField("title")}：${err.message || err}`);
        }
        progress.changeHeadline(`MinerU · 已结束 ${completed + failures.length}/${jobs.size} · 并行 ${concurrency}`);
      };
      let worker = async () => {
        while (queue.length) await runJob(queue.shift());
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
      progress.changeHeadline(`MinerU · 完成 ${completed}/${jobs.size}`);
      progress.startCloseTimer(failures.length ? 15000 : 6000);
      if (failures.length) this.alert(win, "MinerU Reader", `已完成 ${completed} 个，失败 ${failures.length} 个。\n\n${failures.join("\n\n")}`);
    }
    catch (err) {
      Zotero.logError(err);
      progress?.startCloseTimer(6000);
      this.alert(win, "MinerU Reader", `转换失败：${err.message || err}`);
    }
    finally {
      this.busy = false;
    }
  },

  async getPDFAttachment(item) {
    if (!item) {
      return null;
    }

    if (item.isAttachment() && item.attachmentContentType === "application/pdf") {
      let path = await item.getFilePathAsync();
      return path ? item : null;
    }

    if (!item.isRegularItem()) {
      return null;
    }

    for (let id of item.getAttachments()) {
      let attachment = Zotero.Items.get(id);
      if (attachment?.attachmentContentType === "application/pdf") {
        let path = await attachment.getFilePathAsync();
        if (path) {
          return attachment;
        }
      }
    }
    return null;
  },

  async convertAttachment(win, selectedItem, attachment, update = () => {}) {
    let pdfPath = await attachment.getFilePathAsync();
    if (!pdfPath) throw new Error(`找不到 PDF 文件：${attachment.getField("title")}`);
    let outputRoot = PathUtils.join(await this.getOutputRoot(pdfPath),
      `${attachment.libraryID}-${attachment.key}-${Date.now()}`);
    await IOUtils.makeDirectory(outputRoot, { createAncestors: true });
    let events = [];
    let report = update;
    update = text => {
      events.push(`${new Date().toISOString()} ${text}`);
      report(text);
    };
    try {
      let mode = Zotero.Prefs.get("extensions.zotero-mineru-md.mode", true) || "remote";
      update(mode === "remote" ? "上传并解析" : "本地解析");
      let result = mode === "remote"
        ? await this.convertWithRemoteAPI(pdfPath, outputRoot, attachment, update)
        : await this.convertWithLocalCLI(pdfPath, outputRoot);
      update("内嵌图片");
      let parentID = attachment.parentItemID || (selectedItem.isRegularItem() ? selectedItem.id : null);
      let title = parentID ? Zotero.Items.get(parentID).getField("title") : attachment.getField("title");
      let htmlPath = await this.createStandaloneHTML(win, result, title);
      update("保存附件");
      await Zotero.Attachments.importFromFile({
        file: htmlPath, libraryID: attachment.libraryID, parentItemID: parentID,
        contentType: "text/html", charset: "utf-8", title: `${title} · MinerU HTML`
      });
      if (result.markdownPath && Zotero.Prefs.get("extensions.zotero-mineru-md.attachZip", true)) {
        let zipPath = result.zipPath || `${outputRoot}-markdown.zip`;
        if (!result.zipPath && !(await Zotero.File.zipDirectory(result.root, zipPath))) {
          throw new Error("无法打包 Markdown 和图片目录。");
        }
        await Zotero.Attachments.importFromFile({
          file: zipPath, libraryID: attachment.libraryID, parentItemID: parentID,
          contentType: "application/zip", title: `${title} · MinerU Markdown + 图片`
        });
      }
    }
    catch (err) {
      events.push(`${new Date().toISOString()} ERROR ${err.message || err}\n${err.stack || ""}`);
      throw err;
    }
    finally {
      try {
        await IOUtils.writeUTF8(PathUtils.join(outputRoot, "conversion.log"), events.join("\n") + "\n");
      }
      catch (err) { Zotero.logError(err); }
    }
  },

  sanitizeDocument(doc) {
    const allowed = new Set(("a abbr article aside b blockquote br caption code col colgroup dd del details div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img li main mark ol p pre s section small span strong sub summary sup table tbody td tfoot th thead tr u ul math mrow mi mn mo mtext mspace ms mfrac msqrt mroot mstyle mpadded mphantom mfenced menclose msub msup msubsup munder mover munderover mmultiscripts mprescripts none mtable mtr mtd semantics annotation").split(" "));
    const blocked = new Set(["script", "style", "iframe", "object", "embed", "link", "meta", "base", "template", "svg"]);
    const attrs = new Set(["id", "title", "alt", "colspan", "rowspan", "start", "reversed", "open", "display", "mathvariant", "encoding", "stretchy", "fence", "separator", "accent", "accentunder", "linethickness", "columnalign", "rowalign", "columnspan", "rowspan"]);
    for (let node of [...doc.body.querySelectorAll("*")].reverse()) {
      let tag = node.localName.toLowerCase();
      if (blocked.has(tag)) { node.remove(); continue; }
      if (!allowed.has(tag)) { node.replaceWith(...node.childNodes); continue; }
      for (let attr of [...node.attributes]) {
        let name = attr.name.toLowerCase();
        if (tag === "img" && name === "src") continue;
        if (tag === "a" && name === "href" && /^(https?:|mailto:|#)/i.test(attr.value.trim())) continue;
        if (!attrs.has(name)) node.removeAttribute(attr.name);
      }
    }
  },

  async embedImage(source, documentPath, root) {
    // Only raster data and files inside this parse result may enter the saved attachment.
    const mimeTypes = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
      gif: "image/gif", webp: "image/webp", bmp: "image/bmp", avif: "image/avif" };
    if (/^data:image\/(png|jpeg|gif|webp|bmp|avif);base64,[a-z0-9+/=\s]+$/i.test(source)) return source;
    let uri = Services.io.newURI(source, null, Services.io.newURI(Zotero.File.pathToFileURI(documentPath)));
    if (uri.scheme !== "file") throw new Error("解析结果包含外部图片，无法生成离线 HTML。请检查 MinerU 输出。");
    let file = uri.QueryInterface(Ci.nsIFileURL).file;
    let directory = Zotero.File.pathToFile(root);
    if (!file.exists()) throw new Error(`找不到解析图片：${source}`);
    file.normalize();
    directory.normalize();
    if (!directory.contains(file, true) || !file.isFile()) throw new Error("图片不存在或超出解析目录。");
    let mime = mimeTypes[file.leafName.split(".").pop().toLowerCase()];
    if (!mime) throw new Error(`不支持的图片类型：${file.leafName}。请使用 PNG、JPEG 等位图。`);
    let bytes = await IOUtils.read(file.path);
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 32768) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    }
    return `data:${mime};base64,${btoa(binary)}`;
  },

  async createStandaloneHTML(win, result, title) {
    let sourcePath = result.htmlPath || result.markdownPath;
    let source = await IOUtils.readUTF8(sourcePath);
    if (!result.htmlPath) source = this.renderer.marked.parse(source);
    let doc = new win.DOMParser().parseFromString(
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'">' + source, "text/html");
    this.sanitizeDocument(doc);
    let images = new Map();
    for (let img of doc.body.querySelectorAll("img")) {
      let src = img.getAttribute("src");
      if (!src) throw new Error("解析结果中存在没有来源的图片。");
      if (!images.has(src)) images.set(src, await this.embedImage(src, sourcePath, result.root));
      img.setAttribute("src", images.get(src));
    }
    let output = doc.implementation.createHTMLDocument(title || "MinerU");
    let charset = output.createElement("meta");
    charset.setAttribute("charset", "utf-8");
    let csp = output.createElement("meta");
    csp.httpEquiv = "Content-Security-Policy";
    csp.content = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
    let viewport = output.createElement("meta");
    viewport.name = "viewport";
    viewport.content = "width=device-width, initial-scale=1";
    let style = output.createElement("style");
    style.textContent = `
      :root { color-scheme: light dark; }
      body { margin: auto; max-width: 860px; padding: 48px 28px; font: 17px/1.85 system-ui, sans-serif; overflow-wrap: anywhere; }
      h1,h2,h3,h4 { line-height: 1.35; margin-top: 1.8em; text-wrap: balance; }
      h1 { font-size: 2em; } a { color: #3976d4; } img { max-width: 100%; height: auto; }
      figure { margin: 2em 0; text-align: center; } figcaption { font-size: .9em; opacity: .75; }
      table { border-collapse: collapse; display: block; overflow-x: auto; margin: 1.5em 0; font-size: .9em; }
      th,td { border: 1px solid #8886; padding: .5em .8em; } th { background: #8881; }
      pre { overflow-x: auto; padding: 1em; background: #8881; border-radius: 8px; }
      code { font-family: ui-monospace, monospace; font-size: .9em; }
      blockquote { margin-left: 0; padding-left: 1em; border-left: 3px solid #8886; }
      math[display="block"] { display: block; overflow-x: auto; margin: 1em 0; }
      @media (max-width: 600px) { body { padding: 24px 16px; font-size: 16px; } }
      @media print { body { max-width: none; padding: 0; color: black; background: white; } }
    `;
    output.head.prepend(charset, csp, viewport);
    output.head.append(style);
    output.body.innerHTML = doc.body.innerHTML;
    let htmlPath = PathUtils.join(result.root, "mineru-reader.html");
    await IOUtils.writeUTF8(htmlPath, "<!doctype html>\n" + output.documentElement.outerHTML,
      { tmpPath: htmlPath + ".tmp" });
    return htmlPath;
  },

  async convertWithLocalCLI(pdfPath, outputRoot) {
    let command = Zotero.Prefs.get("extensions.zotero-mineru-md.command", true) || "mineru";
    let versionPath = PathUtils.join(outputRoot, "mineru-version.txt");
    try {
      await this.runShell(`${this.shellQuote(command)} --version > ${this.shellQuote(versionPath)} 2>&1`);
    }
    catch (_) {
      await this.runShell(`${this.shellQuote(command)} version --json > ${this.shellQuote(versionPath)} 2>&1`);
    }
    let version = await IOUtils.readUTF8(versionPath);
    let major = Number(version.match(/(?:version["' :]+|mineru[^\d]*)(\d+)\./i)?.[1]);
    if (!major) throw new Error("无法识别 MinerU 版本，请检查本地命令路径。");
    if (major > 4) throw new Error("当前插件支持 MinerU 2、3、4，请检查命令版本。");
    if (major === 4) {
      let kit = command.replace(/mineru(?:\.exe)?$/i, match => match.replace(/mineru/i, "mineru-kit"));
      let zip = PathUtils.join(outputRoot, "result.zip");
      let extra = Zotero.Prefs.get("extensions.zotero-mineru-md.extraArgs", true) || "";
      await this.runShell(`${this.shellQuote(kit)} parse ${this.shellQuote(pdfPath)} --tier standard --format zip -o ${this.shellQuote(zip)} ${extra}`);
      return this.extractResultZip(zip, outputRoot, this.pathBaseName(pdfPath));
    }
    let before = Date.now() - 2000;
    let args = this.buildMinerUArgs(pdfPath, outputRoot);
    await this.runShell(args);

    let markdownPath = await this.findNewestMarkdown(outputRoot, before);
    if (!markdownPath) {
      throw new Error(`MinerU 已结束，但没有在输出目录中找到 Markdown：${outputRoot}`);
    }

    return { markdownPath, htmlPath: null, root: outputRoot };
  },

  async convertWithRemoteAPI(pdfPath, outputRoot, attachment, update) {
    let token = (Zotero.Prefs.get("extensions.zotero-mineru-md.apiToken", true) || "").trim();
    Zotero.debug(`MinerU Markdown: remote API token configured=${!!token}`);
    if (!token) {
      throw new Error("请先在 MinerU Reader 设置中填写 API Token。");
    }

    let fileName = this.pathBaseName(pdfPath) || "zotero.pdf";
    let dataID = `zotero-${attachment.key || attachment.id}-${Date.now()}`;
    let batch = await this.createUploadBatch(fileName, dataID, token);
    let uploadURL = batch.file_urls?.[0];
    if (!uploadURL || !batch.batch_id) {
      throw new Error("MinerU 未返回有效的 batch_id 或上传 URL。");
    }

    await this.uploadFile(uploadURL, pdfPath);
    let result = await this.pollBatchResult(batch.batch_id, dataID, token, update);
    if (!result.full_zip_url) {
      throw new Error("MinerU 任务已完成，但未返回 full_zip_url。");
    }

    update("下载解析结果");
    let zipPath = await this.downloadResultZip(result.full_zip_url, outputRoot, fileName);
    return this.extractResultZip(zipPath, outputRoot, fileName);
  },

  async createUploadBatch(fileName, dataID, token) {
    let body = {
      files: [{
        name: fileName,
        data_id: dataID
      }],
      extra_formats: ["html"],
      model_version: Zotero.Prefs.get("extensions.zotero-mineru-md.modelVersion", true) || "vlm",
      is_ocr: !!Zotero.Prefs.get("extensions.zotero-mineru-md.isOCR", true),
      language: Zotero.Prefs.get("extensions.zotero-mineru-md.lang", true) || "ch",
      enable_formula: !!Zotero.Prefs.get("extensions.zotero-mineru-md.enableFormula", true),
      enable_table: !!Zotero.Prefs.get("extensions.zotero-mineru-md.enableTable", true)
    };
    return this.requestJSON("/api/v4/file-urls/batch", {
      method: "POST",
      token,
      body
    }).then(response => response.data);
  },

  async uploadFile(uploadURL, pdfPath) {
    let data = await IOUtils.read(pdfPath);
    let response = await fetch(uploadURL, {
      signal: Zotero.getMainWindow().AbortSignal.timeout(300000), credentials: "omit",
      method: "PUT",
      body: data
    });
    if (!response.ok) {
      throw new Error(`上传 PDF 到 MinerU 失败：HTTP ${response.status}`);
    }
  },

  async pollBatchResult(batchID, dataID, token, update = () => {}) {
    let intervalSeconds = Number(Zotero.Prefs.get("extensions.zotero-mineru-md.pollIntervalSeconds", true)) || 5;
    let maxPolls = Number(Zotero.Prefs.get("extensions.zotero-mineru-md.maxPolls", true)) || 120;

    for (let i = 0; i < maxPolls; i++) {
      let response = await this.requestJSON(`/api/v4/extract-results/batch/${encodeURIComponent(batchID)}`, {
        method: "GET",
        token
      });

      let results = response.data?.extract_result || [];
      let result = results.find(item => item.data_id === dataID);
      if (result) {
        let states = { pending: "排队中", "waiting-file": "等待上传", running: "解析中", converting: "生成 HTML" };
        update(states[result.state] || "等待解析");
        if (result.state === "done") {
          return result;
        }
        if (result.state === "failed") {
          throw new Error(`MinerU 解析失败：${result.err_msg || "未知错误"}`);
        }
      }

      await Zotero.Promise.delay(intervalSeconds * 1000);
    }

    throw new Error(`MinerU 解析超时：batch_id=${batchID}`);
  },

  async downloadResultZip(zipURL, outputRoot, fileName) {
    let response = await fetch(zipURL, { signal: Zotero.getMainWindow().AbortSignal.timeout(300000), credentials: "omit" });
    if (!response.ok) {
      throw new Error(`下载 MinerU 结果 zip 失败：HTTP ${response.status}`);
    }

    let bytes = new Uint8Array(await response.arrayBuffer());
    let baseName = this.safeBaseName(fileName);
    let zipPath = PathUtils.join(outputRoot, `${baseName}.mineru.zip`);
    await IOUtils.write(zipPath, bytes, { tmpPath: `${zipPath}.tmp` });
    return zipPath;
  },

  extractResultZip(zipPath, outputRoot, fileName) {
    let zipFile = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    zipFile.initWithPath(zipPath);

    let reader = Cc["@mozilla.org/libjar/zip-reader;1"].createInstance(Ci.nsIZipReader);
    reader.open(zipFile);
    try {
      let entryName = this.findZipEntry(reader, "full.md") || this.findZipEntry(reader, ".md", true);
      let htmlEntry = this.findZipEntry(reader, ".html", true);
      if (!entryName && !htmlEntry) throw new Error("MinerU 结果中没有 Markdown 或 HTML。");

      let resultDir = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      resultDir.initWithPath(PathUtils.join(outputRoot, `${this.safeBaseName(fileName)}-assets`));
      resultDir.createUnique(Ci.nsIFile.DIRECTORY_TYPE, 0o755);

      this.extractZipTree(reader, resultDir);

      return {
        markdownPath: entryName ? PathUtils.join(resultDir.path, ...entryName.split("/")) : null,
        htmlPath: htmlEntry ? PathUtils.join(resultDir.path, ...htmlEntry.split("/")) : null,
        zipPath,
        root: resultDir.path
      };
    }
    finally {
      reader.close();
    }
  },

  extractZipTree(reader, outputDir) {
    let entries = reader.findEntries("*");
    let totalBytes = 0;
    let count = 0;
    while (entries.hasMore()) {
      let entryName = entries.getNext();
      if (!entryName || /[\\\x00]/.test(entryName) || entryName.startsWith("/") ||
          entryName.split("/").some(part => part === ".." || part.includes(":"))) {
        throw new Error("MinerU 压缩包包含不安全的路径。");
      }
      let entry = reader.getEntry(entryName);
      totalBytes += entry.realSize;
      if ((entry.permissions & 0o170000) === 0o120000 || ++count > 20000 || totalBytes > 1024 * 1024 * 1024 || entry.realSize > 256 * 1024 * 1024) {
        throw new Error("MinerU 压缩包包含符号链接或过大的文件。");
      }

      let parts = entryName.split("/").filter(part => part && part !== ".");
      if (!parts.length) continue;
      let target = outputDir.clone();
      // Walk existing parents; macOS normalize() fails for not-yet-created files.
      for (let index = 0; index < parts.length; index++) {
        target.append(parts[index]);
        if (target.exists() && target.isSymlink()) throw new Error("压缩包路径包含符号链接。");
        if (index < parts.length - 1 || entry.isDirectory) {
          if (!target.exists()) target.create(Ci.nsIFile.DIRECTORY_TYPE, 0o755);
          if (!target.isDirectory()) throw new Error("压缩包目录与文件冲突。");
        }
      }
      if (entry.isDirectory) continue;
      if (target.exists()) target.remove(false);
      reader.extract(entryName, target);
      if (target.isSymlink()) {
        target.remove(false);
        throw new Error("MinerU 压缩包包含符号链接。");
      }
    }
  },

  findZipEntry(reader, fileName, suffix = false) {
    let entries = reader.findEntries("*");
    while (entries.hasMore()) {
      let entryName = entries.getNext();
      if (!entryName.endsWith("/") && (suffix ? entryName.toLowerCase().endsWith(fileName) :
          entryName === fileName || entryName.endsWith(`/${fileName}`))) {
        return entryName;
      }
    }
    return null;
  },

  async requestJSON(path, { method, token, body }) {
    let baseURL = this.normalizeAPIBaseURL(Zotero.Prefs.get("extensions.zotero-mineru-md.apiBaseURL", true));
    let url = `${baseURL}${path}`;
    Zotero.debug(`MinerU Markdown: ${method} ${url}`);
    let response = await fetch(url, {
      signal: Zotero.getMainWindow().AbortSignal.timeout(120000), credentials: "omit",
      method,
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
        "Accept": "*/*"
      },
      body: body ? JSON.stringify(body) : undefined
    });

    let text = await response.text();
    let json;
    try {
      json = text ? JSON.parse(text) : {};
    }
    catch (_) {
      let preview = "响应格式不正确";
      throw new Error(`MinerU API 返回非 JSON 内容：HTTP ${response.status}，url=${url}，body=${preview}`);
    }

    if (!response.ok || json.code !== 0) {
      throw new Error(`MinerU API 请求失败：HTTP ${response.status}，url=${url}，code=${json.code}，msg=${json.msg || ""}`);
    }
    return json;
  },

  normalizeAPIBaseURL(value) {
    let baseURL = String(value || "").trim() || "https://mineru.net";
    baseURL = baseURL.replace(/\/+$/, "");

    if (/^https?:\/\/mineru\.net(\/|$)/.test(baseURL)) {
      return "https://mineru.net";
    }
    if (baseURL === "mineru.net") {
      return "https://mineru.net";
    }
    return baseURL;
  },

  buildMinerUArgs(pdfPath, outputRoot) {
    let command = Zotero.Prefs.get("extensions.zotero-mineru-md.command", true) || "mineru";
    let backend = Zotero.Prefs.get("extensions.zotero-mineru-md.backend", true) || "hybrid-auto-engine";
    let lang = Zotero.Prefs.get("extensions.zotero-mineru-md.lang", true) || "";
    let extraArgs = Zotero.Prefs.get("extensions.zotero-mineru-md.extraArgs", true) || "";

    let parts = [
      this.shellQuote(command),
      "-p", this.shellQuote(pdfPath),
      "-o", this.shellQuote(outputRoot),
      "-b", this.shellQuote(backend)
    ];
    if (lang) {
      parts.push("-l", this.shellQuote(lang));
    }
    if (extraArgs.trim()) {
      parts.push(extraArgs.trim());
    }
    return parts.join(" ");
  },

  runShell(commandLine) {
    return new Promise((resolve, reject) => {
      let shell = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      shell.initWithPath(Zotero.isWin ? "C:\\Windows\\System32\\cmd.exe" : (Zotero.isMac ? "/bin/zsh" : "/bin/sh"));

      let args = Zotero.isWin ? ["/d", "/s", "/c", commandLine] : ["-lc", commandLine];
      let process = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
      process.init(shell);
      process.runAsync(args, args.length, {
        observe(subject, topic) {
          if (topic !== "process-finished" && topic !== "process-failed") {
            return;
          }
          let exitValue = subject.QueryInterface(Ci.nsIProcess).exitValue;
          if (topic === "process-finished" && exitValue === 0) {
            resolve();
          }
          else {
            reject(new Error(`MinerU 命令执行失败，退出码：${exitValue}`));
          }
        }
      });
    });
  },

  async getOutputRoot(pdfPath) {
    let configured = Zotero.Prefs.get("extensions.zotero-mineru-md.outputDir", true);
    if (configured) {
      return configured;
    }

    return PathUtils.join(Zotero.DataDirectory.dir, "mineru-md-output");
  },

  async findNewestMarkdown(root, since) {
    let newest = null;
    let newestMtime = since;
    let stack = [root];

    while (stack.length) {
      let current = stack.pop();
      let children;
      try {
        children = await IOUtils.getChildren(current);
      }
      catch (_) {
        continue;
      }

      for (let child of children) {
        let stat = await IOUtils.stat(child);
        if (stat.type === "directory") {
          stack.push(child);
        }
        else if (child.toLowerCase().endsWith(".md") && stat.lastModified >= newestMtime) {
          newest = child;
          newestMtime = stat.lastModified;
        }
      }
    }
    return newest;
  },

  safeBaseName(fileName) {
    return String(fileName)
      .replace(/\.[^.]+$/, "")
      .replace(/[^A-Za-z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "") || "mineru";
  },

  pathBaseName(path) {
    return String(path).split(/[\\/]/).pop();
  },

  shellQuote(value) {
    if (Zotero.isWin) {
      return `"${String(value).replace(/"/g, '\\"')}"`;
    }
    return `'${String(value).replace(/'/g, "'\\''")}'`;
  },

  alert(win, title, message) {
    Services.prompt.alert(win, title, message);
  }
};

function startup(data, reason) {
  return MinerUMarkdown.startup(data, reason);
}

function shutdown(data, reason) {
  if (reason !== APP_SHUTDOWN) {
    MinerUMarkdown.shutdown(data, reason);
  }
}

function install() {}
function uninstall() {}

function onMainWindowLoad(data) {
  MinerUMarkdown.onMainWindowLoad(data);
}

function onMainWindowUnload(data) {
  MinerUMarkdown.onMainWindowUnload(data);
}
