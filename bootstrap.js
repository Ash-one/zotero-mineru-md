// SPDX-License-Identifier: GPL-3.0-only
var MinerUMarkdown = {
  id: "zotero-mineru-md@example.com",
  rootURI: "",
  registeredMenuIDs: [],
  jobs: [],
  retryControllers: new Set(),

  get busy() {
    return !!this.running || this.retryControllers.size > 0;
  },

  async startup({ rootURI }) {
    this.rootURI = rootURI;
    this.stopped = false;
    Zotero.MinerUReaderQueue = {
      getSnapshot: () => this.getQueueSnapshot(),
      retryAttachments: id => this.retryAttachments(id)
    };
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

  shutdown(removeMenus = true) {
    this.stopped = true;
    this.running?.abort();
    MinerUCallbacks.close();
    for (let controller of this.retryControllers) controller.abort();
    this.running = null;
    this.jobs = [];
    this.queueMode = null;
    delete Zotero.MinerUReaderQueue;
    this.notifyQueue();
    if (removeMenus) this.unregisterMenus();
  },

  getQueueSnapshot() {
    return {
      mode: this.queueMode || null,
      jobs: this.jobs.map(({id, title, state, detail, pending}) => {
        let retry = pending?.filter(output => output.path).map(output => output.label).join("、");
        return { id, title, state, detail, retryable: !!retry && state === "partial" && !this.running,
          retryLabel: retry ? `补存 ${retry}` : "" };
      })
    };
  },

  notifyQueue() {
    Services.obs.notifyObservers(null, "zotero-mineru-md-queue-changed");
  },

  setJobState(job, state, detail) {
    if (job.state === state && job.detail === detail) return;
    job.state = state;
    job.detail = detail;
    this.notifyQueue();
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

  readBatchConfig() {
    let pref = name => Zotero.Prefs.get("extensions.zotero-mineru-md." + name, true);
    let mode = pref("mode") || "remote";
    let common = { mode, attachZip: !!pref("attachZip"), outputDir: pref("outputDir"), lang: pref("lang") };
    if (mode === "local") {
      return Object.freeze({ ...common, concurrency: 1, command: pref("command") || "mineru",
        backend: pref("backend") || "hybrid-auto-engine", extraArgs: pref("extraArgs") || "" });
    }
    if (mode !== "remote") throw new Error("请重新选择本地或云端运行方式。");
    return Object.freeze({ ...common,
      baseURL: this.normalizeAPIBaseURL(pref("apiBaseURL")), token: (pref("apiToken") || "").trim(),
      concurrency: Math.max(1, Math.min(10, Math.trunc(Number(pref("concurrency"))) || 3)),
      modelVersion: pref("modelVersion") || "vlm", isOCR: !!pref("isOCR"),
      attachDocx: !!pref("attachDocx"), attachLatex: !!pref("attachLatex"),
      callback: MinerUCallbacks.readSettings(pref),
      enableFormula: !!pref("enableFormula"), enableTable: !!pref("enableTable"),
      pollIntervalSeconds: Number(pref("pollIntervalSeconds")) || 5, maxPolls: Number(pref("maxPolls")) || 120
    });
  },

  async convertSelected(win) {
    if (this.stopped || this.busy) return;
    let controller = new win.AbortController();
    this.running = controller;
    let { signal } = controller;
    let progress;
    try {
      let jobs = new Map();
      for (let item of win.ZoteroPane.getSelectedItems()) {
        let attachment = await this.getPDFAttachment(item);
        signal.throwIfAborted();
        if (attachment) jobs.set(attachment.id, { item, attachment });
      }
      if (!jobs.size) {
        this.alert(win, "MinerU Reader", "请选择带有本地 PDF 的文献条目或 PDF 附件。");
        return;
      }
      let config = this.readBatchConfig();
      let { mode, concurrency } = config;
      if (mode === "remote") {
        if (!config.token) throw new Error("请先在 MinerU Reader 设置中填写 API Token。");
        let eligible = 0;
        for (let job of jobs.values()) {
          try {
            this.requireEditableLibrary(job.attachment);
            job.pdfPath = await job.attachment.getFilePathAsync();
            let file = job.pdfPath && Zotero.File.pathToFile(job.pdfPath);
            if (!file || !file.isFile() || !file.isReadable()) throw new Error("本机无法读取该 PDF。");
            job.dataID = `zotero-${job.attachment.libraryID}-${job.attachment.id}-${Date.now()}`;
            eligible++;
          }
          catch (err) { job.error = err; }
          signal.throwIfAborted();
        }
        let callbackNotice = config.callback ? `\nMinerU 将向 ${config.callback.url} 发送包含解析结果的通知。` : "";
        if (eligible && !Services.prompt.confirm(win, "上传 PDF 到 MinerU",
          `本批将使用已配置的 API Token 连接 ${config.baseURL}，并上传 ${eligible} 个 PDF 供该服务解析。${callbackNotice}\n是否继续？`)) return;
      }
      signal.throwIfAborted();

      progress = new Zotero.ProgressWindow({ window: win, closeOnClick: false });
      progress.changeHeadline("MinerU · 生成阅读版 HTML");
      progress.show();
      let completed = 0;
      let failures = [];
      let partial = 0;
      let queue = [...jobs.values()].map(job => {
        let { attachment } = job;
        let parentTitle = attachment.parentItemID && Zotero.Items.get(attachment.parentItemID)?.getField("title");
        let title = [parentTitle, attachment.attachmentFilename].filter(Boolean).join(" · ") || attachment.getField("title");
        return { ...job, row: new progress.ItemProgress("attachment", `${title} · 等待开始`),
          status: { id: attachment.id, title, state: "waiting", detail: "等待开始" } };
      });
      this.queueMode = mode;
      this.jobs = queue.map(job => job.status);
      this.notifyQueue();
      let updateJob = ({ status, row }, text, state = "running") => {
        this.setJobState(status, state, text);
        if (!win.closed) row.setText(`${status.title} · ${text}`);
      };
      let headline = () => {
        if (!win.closed) progress.changeHeadline(`MinerU · 已结束 ${completed + partial + failures.length}/${jobs.size} · 并行 ${concurrency}`);
      };
      let fail = (job, err) => {
        if (signal.aborted) return;
        Zotero.logError(err);
        if (!win.closed) job.row.setError();
        updateJob(job, err.message || String(err), "failed");
        failures.push(`${job.status.title}：${err.message || err}`);
        headline();
      };
      let runJob = async job => {
        let { item, attachment, row, status } = job;
        let update = (text, state) => updateJob(job, text, state);
        try {
          signal.throwIfAborted();
          this.requireEditableLibrary(attachment);
          let pending = await this.convertAttachment(win, item, attachment, update, config, signal, job);
          signal.throwIfAborted();
          if (pending?.length) {
            status.pending = pending;
            partial++;
            update(this.describePending(pending), "partial");
          }
          else {
            completed++;
            update("已保存", "saved");
          }
          if (!win.closed) row.setProgress(100);
        }
        catch (err) { fail(job, err); return; }
        headline();
      };
      if (mode === "remote") {
        await this.runRemoteQueue(queue, config, signal, updateJob, runJob, fail);
      }
      else {
        for (let job of queue) {
          if (signal.aborted) break;
          await runJob(job);
        }
      }
      if (signal.aborted || win.closed) return;
      progress.changeHeadline(`MinerU · 完成 ${completed}/${jobs.size}` + (partial ? ` · ${partial} 篇部分保存，详见设置页` : ""));
      progress.startCloseTimer(failures.length || partial ? 15000 : 6000);
      if (failures.length) this.alert(win, "MinerU Reader", `已完成 ${completed} 个，失败 ${failures.length} 个。\n\n${failures.join("\n\n")}`);
    }
    catch (err) {
      if (signal.aborted) return;
      Zotero.logError(err);
      progress?.startCloseTimer(6000);
      this.alert(win, "MinerU Reader", `转换失败：${err.message || err}`);
    }
    finally {
      if (this.running === controller) {
        MinerUCallbacks.close();
        this.running = null;
        this.notifyQueue();
      }
      if (signal.aborted && !win.closed) progress?.close();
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

  requireEditableLibrary(attachment) {
    let library = Zotero.Libraries.get(attachment.libraryID);
    if (!library.editable || !library.filesEditable) throw new Error("当前文献库没有添加附件的权限。");
  },

  async createOutputDirectory(attachment, config) {
    let root = PathUtils.join(config.outputDir || PathUtils.join(Zotero.DataDirectory.dir, "mineru-md-output"),
      `${attachment.libraryID}-${attachment.key}-${Date.now()}`);
    await IOUtils.makeDirectory(root, { createAncestors: true });
    return root;
  },

  async writeConversionLog(outputRoot, events) {
    try {
      await IOUtils.writeUTF8(PathUtils.join(outputRoot, "conversion.log"), events.join("\n") + "\n");
    }
    catch (err) { Zotero.logError(err); }
  },

  async convertAttachment(win, selectedItem, attachment, update, config, signal, job = {}) {
    let pdfPath = job.pdfPath || await attachment.getFilePathAsync();
    signal.throwIfAborted();
    if (!pdfPath) throw new Error(`找不到 PDF 文件：${attachment.getField("title")}`);
    let outputRoot = job.outputRoot || await this.createOutputDirectory(attachment, config);
    let events = job.events || [];
    let report = update;
    update = text => {
      signal.throwIfAborted();
      events.push(`${new Date().toISOString()} ${text}`);
      report(text);
    };
    try {
      let result;
      if (config.mode === "remote") {
        update("下载解析结果");
        let fileName = this.pathBaseName(pdfPath);
        let zipPath = await this.downloadResultZip(job.zipURL, outputRoot, fileName, signal);
        signal.throwIfAborted();
        result = this.extractResultZip(zipPath, outputRoot, fileName);
      }
      else {
        update("本地解析");
        result = await this.convertWithLocalCLI(pdfPath, outputRoot, config, signal);
      }
      update("内嵌图片");
      let parentID = attachment.parentItemID || (selectedItem.isRegularItem() ? selectedItem.id : null);
      let title = parentID ? Zotero.Items.get(parentID).getField("title") : attachment.getField("title");
      title = title.trim();
      if (!title || (!parentID && /^pdf$/i.test(title))) {
        title = this.pathBaseName(pdfPath).replace(/\.pdf$/i, "") || attachment.key;
      }
      let fileBaseName = Zotero.File.getValidFileName(title);
      let htmlPath = await this.createStandaloneHTML(win, result, title);
      update("保存附件");
      await Zotero.Attachments.importFromFile({
        file: htmlPath, fileBaseName, libraryID: attachment.libraryID, parentItemID: parentID,
        contentType: "text/html", charset: "utf-8", title: `${title} · MinerU HTML`
      });
      let common = { libraryID: attachment.libraryID, parentID };
      let outputs = [];
      if (config.attachZip) {
        outputs.push({ ...common, label: "ZIP", title: `${title} · MinerU Markdown + 图片`, fileBaseName: `${fileBaseName} - MinerU`,
          contentType: "application/zip", path: result.zipPath || (result.markdownPath && `${outputRoot}-markdown.zip`),
          packFrom: result.zipPath ? null : result.root });
      }
      if (config.attachDocx) {
        outputs.push({ ...common, label: "Word", title: `${title} · MinerU Word`, fileBaseName, path: result.docxPath,
          contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
      }
      if (config.attachLatex) {
        outputs.push({ ...common, label: "LaTeX", title: `${title} · MinerU LaTeX 项目`, contentType: "application/zip",
          fileBaseName: `${fileBaseName} - LaTeX`,
          path: result.texPath && PathUtils.join(outputRoot, "latex-project.zip"), packFrom: result.root,
          omit: [result.htmlPath, result.markdownPath, result.docxPath, htmlPath] });
      }
      if (outputs.length) update("HTML 已保存，正在保存附加格式");
      let pending = await this.saveAttachments(outputs, signal);
      if (pending.length) update(this.describePending(pending));
      return pending;
    }
    catch (err) {
      events.push(`${new Date().toISOString()} ERROR ${err.message || err}\n${err.stack || ""}`);
      throw err;
    }
    finally {
      await this.writeConversionLog(outputRoot, events);
    }
  },

  describePending(pending) {
    return "HTML 已保存。" + pending.map(output => `${output.label} 未保存：${output.error}`).join("。");
  },

  async saveAttachments(outputs, signal) {
    let pending = [];
    for (let output of outputs) {
      signal.throwIfAborted();
      if (output.path) {
        try {
          await this.saveOutput(output, signal);
          continue;
        }
        catch (err) {
          signal.throwIfAborted();
          output.error = err.message || String(err);
          Zotero.logError(err);
        }
      }
      else output.error = "解析结果包未包含此格式";
      pending.push(output);
    }
    return pending;
  },

  async saveOutput(output, signal) {
    signal.throwIfAborted();
    if (output.packFrom) {
      await this.packLocalZip(output.packFrom, output.path, signal, output.omit);
      output.packFrom = null;
    }
    signal.throwIfAborted();
    await Zotero.Attachments.importFromFile({
      file: output.path, fileBaseName: output.fileBaseName, libraryID: output.libraryID, parentItemID: output.parentID,
      contentType: output.contentType, title: output.title
    });
  },

  async packLocalZip(root, zipPath, signal, omit = []) {
    let writer = Cc["@mozilla.org/zipwriter;1"].createInstance(Ci.nsIZipWriter);
    let tempPath = await IOUtils.createUniqueFile(PathUtils.parent(zipPath), "mineru-pack.tmp", 0o600);
    try {
      writer.open(Zotero.File.pathToFile(tempPath), 0x04 | 0x20); // read-write, truncate
      try {
        let directories = [{ path: root, prefix: "" }];
        let hasFiles = false;
        while (directories.length) {
          signal.throwIfAborted();
          let { path, prefix } = directories.pop();
          for (let child of await IOUtils.getChildren(path)) {
            if (omit.includes(child)) continue;
            let file = Zotero.File.pathToFile(child);
            if (file.leafName.startsWith(".") || file.isSymlink() || file.isHidden()) continue;
            let entry = prefix + file.leafName;
            if (file.isDirectory()) directories.push({ path: child, prefix: entry + "/" });
            else if (file.isFile()) {
              writer.addEntryFile(entry, Ci.nsIZipWriter.COMPRESSION_DEFAULT, file, true);
              hasFiles = true;
            }
          }
        }
        signal.throwIfAborted();
        if (!hasFiles) throw new Error("没有可打包的 Markdown 或图片文件。");
        await new Promise((resolve, reject) => writer.processQueue({
          onStartRequest() {},
          onStopRequest(_request, status) {
            if (Components.isSuccessCode(status)) resolve();
            else reject(new Error("写入 ZIP 失败，请检查磁盘空间和目录权限。"));
          }
        }, null));
      }
      finally { writer.close(); }
      signal.throwIfAborted();
      await IOUtils.move(tempPath, zipPath, { noOverwrite: true });
    }
    catch (err) {
      await IOUtils.remove(tempPath, { ignoreAbsent: true });
      throw err;
    }
  },

  async retryAttachments(id) {
    let job = this.jobs.find(job => job.id === id);
    if (this.stopped || this.running || job?.state !== "partial" || !job.pending?.some(output => output.path)) return;
    let win = Zotero.getMainWindow();
    let controller = new win.AbortController();
    this.retryControllers.add(controller);
    this.setJobState(job, "running", "正在补存附件");
    try {
      job.pending = await this.saveAttachments(job.pending, controller.signal);
      if (controller.signal.aborted) return;
      if (job.pending.length) this.setJobState(job, "partial", this.describePending(job.pending));
      else this.setJobState(job, "saved", "全部附件已保存");
    }
    finally {
      this.retryControllers.delete(controller);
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

  async convertWithLocalCLI(pdfPath, outputRoot, config, signal) {
    let { command } = config;
    let versionPath = PathUtils.join(outputRoot, "mineru-version.txt");
    try {
      await this.runShell(`${this.shellQuote(command)} --version > ${this.shellQuote(versionPath)} 2>&1`, signal);
    }
    catch (_) {
      signal?.throwIfAborted();
      await this.runShell(`${this.shellQuote(command)} version --json > ${this.shellQuote(versionPath)} 2>&1`, signal);
    }
    let version = await IOUtils.readUTF8(versionPath);
    let major = Number(version.match(/(?:version["' :]+|mineru[^\d]*)(\d+)\./i)?.[1]);
    if (!major) throw new Error("无法识别 MinerU 版本，请检查本地命令路径。");
    if (major > 4) throw new Error("当前插件支持 MinerU 2、3、4，请检查命令版本。");
    if (major === 4) {
      let kit = command.replace(/mineru(?:\.exe)?$/i, match => match.replace(/mineru/i, "mineru-kit"));
      let zip = PathUtils.join(outputRoot, "result.zip");
      await this.runShell(`${this.shellQuote(kit)} parse ${this.shellQuote(pdfPath)} --tier standard --format zip -o ${this.shellQuote(zip)} ${config.extraArgs}`, signal);
      signal?.throwIfAborted();
      return this.extractResultZip(zip, outputRoot, this.pathBaseName(pdfPath));
    }
    let before = Date.now() - 2000;
    let args = this.buildMinerUArgs(pdfPath, outputRoot, config);
    await this.runShell(args, signal);
    signal?.throwIfAborted();

    let markdownPath = await this.findNewestMarkdown(outputRoot, before);
    if (!markdownPath) {
      throw new Error(`MinerU 已结束，但没有在输出目录中找到 Markdown：${outputRoot}`);
    }

    return { markdownPath, htmlPath: null, root: outputRoot };
  },

  async runRemoteQueue(queue, config, signal, update, finish, fail) {
    let eligible = [];
    for (let job of queue) {
      if (job.error) fail(job, job.error);
      else eligible.push(job);
    }
    let slots = config.concurrency;
    let waiting = [];
    let limited = async work => {
      if (slots > 0) slots--;
      else await new Promise(resolve => waiting.push(resolve));
      try { signal.throwIfAborted(); return await work(); }
      finally { if (waiting.length) waiting.shift()(); else slots++; }
    };

    let report = (job, text) => {
      job.events.push(`${new Date().toISOString()} ${text}`);
      update(job, text);
    };
    let rejectJob = async (job, err) => {
      fail(job, err);
      if (job.outputRoot) {
        job.events.push(`${new Date().toISOString()} ERROR ${err.message || err}`);
        await this.writeConversionLog(job.outputRoot, job.events);
      }
    };
    let runGroup = async jobs => {
      let batchID;
      let pending = new Map();
      let completed = [];
      try {
        let prepared = await Promise.all(jobs.map(async job => {
          job.events = [];
          try {
            job.outputRoot = await limited(() => this.createOutputDirectory(job.attachment, config));
            report(job, "申请上传地址");
            return job;
          }
          catch (err) { await rejectJob(job, err); return null; }
        }));
        let group = prepared.filter(Boolean);
        for (let job of group) pending.set(job.dataID, job);
        if (!group.length) return;
        let files = group.map(job => ({ name: this.pathBaseName(job.pdfPath), data_id: job.dataID, is_ocr: config.isOCR }));
        let batch = await limited(() => this.createUploadBatch(files, config, signal));
        batchID = batch?.batch_id;
        if (!batchID || !Array.isArray(batch.file_urls) || batch.file_urls.length !== group.length) {
          throw new Error("MinerU 返回的批次或上传地址数量与文件不匹配。");
        }

        // Waiting for server results must never occupy a slot needed to upload the rest of the batch.
        await Promise.all(group.map(async (job, i) => {
          try {
            await limited(async () => {
              report(job, "上传 PDF");
              await this.uploadFile(batch.file_urls[i], job.pdfPath, signal);
            });
            report(job, "等待解析");
          }
          catch (err) { pending.delete(job.dataID); await rejectJob(job, err); }
        }));
        await this.pollUploadBatch(batchID, pending, config, signal, report, (job, result) => {
          if (result.state === "failed" || !result.full_zip_url) {
            let message = result.state === "failed" ? `MinerU 解析失败：${result.err_msg || "未知错误"}` : "MinerU 未返回结果 ZIP 地址。";
            completed.push(rejectJob(job, new Error(message)));
          }
          else {
            job.zipURL = result.full_zip_url;
            completed.push(limited(() => finish(job)).catch(err => rejectJob(job, err)));
          }
        });
      }
      catch (err) { await Promise.all([...pending.values()].map(job => rejectJob(job, err))); }
      finally {
        try { await Promise.all(completed); }
        finally { MinerUCallbacks.finish(batchID); }
      }
    };
    let groups = [];
    // The current API management guide limits each file-urls/batch request to 50 files.
    for (let start = 0; start < eligible.length; start += 50) {
      groups.push(runGroup(eligible.slice(start, start + 50)));
    }
    await Promise.all(groups);
  },

  async createUploadBatch(files, config, signal) {
    let body = {
      files,
      extra_formats: ["html", ...(config.attachDocx ? ["docx"] : []), ...(config.attachLatex ? ["latex"] : [])],
      model_version: config.modelVersion,
      language: config.lang || "ch",
      enable_formula: config.enableFormula,
      enable_table: config.enableTable
    };
    let callback = MinerUCallbacks.forUpload(config.callback);
    if (callback) {
      body.callback = callback.url;
      body.seed = callback.seed;
    }
    let response = await this.requestJSON("/api/v4/file-urls/batch", {
      method: "POST",
      config,
      signal,
      body
    });
    signal?.throwIfAborted();
    MinerUCallbacks.track(response.data?.batch_id, body.files, callback);
    return response.data;
  },

  async uploadFile(uploadURL, pdfPath, signal) {
    let url = this.serviceURL(uploadURL);
    signal?.throwIfAborted();
    let file = await Zotero.getMainWindow().File.createFromFileName(pdfPath);
    let response = await fetch(url.href, {
      signal: this.requestSignal(signal, 300000), credentials: "omit", redirect: "error",
      method: "PUT",
      // A file-backed slice streams the PDF without adding a MIME type to the signed PUT.
      body: file.slice(0, file.size, "")
    });
    if (!response.ok) {
      throw new Error(`上传 PDF 到 MinerU 失败：HTTP ${response.status}`);
    }
  },

  async pollUploadBatch(batchID, pending, config, signal, report, finish) {
    const states = { pending: "排队中", "waiting-file": "等待上传", running: "解析中", converting: "生成 HTML" };
    for (let i = 0; pending.size && i < config.maxPolls; i++) {
      let response = await this.requestJSON(`/api/v4/extract-results/batch/${encodeURIComponent(batchID)}`, {
        method: "GET", config, signal
      });
      for (let result of response.data?.extract_result || []) {
        let job = pending.get(result.data_id);
        if (!job) continue;
        if (result.state === "done" || result.state === "failed") {
          pending.delete(result.data_id);
          finish(job, result);
        }
        else report(job, states[result.state] || "等待解析");
      }
      if (pending.size && i + 1 < config.maxPolls) {
        await this.waitForBatchPoll(batchID, config.pollIntervalSeconds * 1000, signal);
      }
    }
    if (pending.size) throw new Error(`MinerU 解析超时：batch_id=${batchID}`);
  },

  waitForBatchPoll(batchID, delayMs, signal) {
    signal?.throwIfAborted();
    let batch = MinerUCallbacks.batches.get(batchID);
    if (batch?.pending) {
      batch.pending = false;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      function done() {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        if (batch) batch.wake = null;
        if (signal?.aborted) reject(signal.reason);
        else resolve();
      }
      let timer = setTimeout(done, delayMs);
      if (batch) batch.wake = done;
      signal?.addEventListener("abort", done, { once: true });
    });
  },

  async downloadResultZip(zipURL, outputRoot, fileName, signal) {
    let deadline = this.requestSignal(signal, 300000);
    let response = await fetch(this.serviceURL(zipURL).href, {
      signal: deadline, credentials: "omit", redirect: "error"
    });
    if (!response.ok) {
      throw new Error(`下载 MinerU 结果 zip 失败：HTTP ${response.status}`);
    }

    if (!response.body) throw new Error("MinerU 返回了空 ZIP。");
    const maxBytes = 1024 * 1024 * 1024;
    let zipPath = PathUtils.join(outputRoot, `${this.safeBaseName(fileName)}.mineru.zip`);
    let reader = response.body.getReader();
    let tempPath;
    try {
      if (Number(response.headers.get("Content-Length")) > maxBytes) throw new Error("下载的 ZIP 超过 1 GiB。");
      tempPath = await IOUtils.createUniqueFile(outputRoot, "mineru-download.tmp", 0o600);
      let size = 0;
      while (true) {
        deadline.throwIfAborted();
        let { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new Error("下载的 ZIP 超过 1 GiB。");
        await IOUtils.write(tempPath, value, { mode: "append" });
      }
      deadline.throwIfAborted();
      if (!size) throw new Error("MinerU 返回了空 ZIP。");
      await IOUtils.move(tempPath, zipPath, { noOverwrite: true });
      return zipPath;
    }
    catch (err) {
      await reader.cancel().catch(() => {});
      if (tempPath) await IOUtils.remove(tempPath);
      throw err;
    }
    finally {
      reader.releaseLock();
    }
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

      let docxEntry = this.findZipEntry(reader, ".docx", true);
      let texEntry = this.findZipEntry(reader, ".tex", true);
      return {
        markdownPath: entryName ? PathUtils.join(resultDir.path, ...entryName.split("/")) : null,
        htmlPath: htmlEntry ? PathUtils.join(resultDir.path, ...htmlEntry.split("/")) : null,
        docxPath: docxEntry ? PathUtils.join(resultDir.path, ...docxEntry.split("/")) : null,
        texPath: texEntry ? PathUtils.join(resultDir.path, ...texEntry.split("/")) : null,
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

  requestSignal(signal, timeout) {
    let signals = Zotero.getMainWindow().AbortSignal;
    let deadline = signals.timeout(timeout);
    return signal ? signals.any([signal, deadline]) : deadline;
  },

  async requestJSON(path, { method, config, body, signal }) {
    let url = `${config.baseURL}${path}`;
    Zotero.debug(`MinerU Markdown: ${method} ${url}`);
    let response = await fetch(url, {
      signal: this.requestSignal(signal, 120000), credentials: "omit", redirect: "error",
      method,
      headers: {
        "Authorization": `Bearer ${config.token}`,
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
    let base = String(value || "").trim();
    let url = this.serviceURL(!base || base === "mineru.net" ? "https://mineru.net" : base, true);
    return url.href.replace(/\/+$/, "");
  },

  serviceURL(value, apiBase = false) {
    let url;
    try { url = new URL(value); }
    catch (_) { throw new Error("MinerU 服务 URL 无效。"); }
    if (url.username || url.password || url.href.includes("#") || (apiBase && url.href.includes("?"))) {
      throw new Error("MinerU 服务 URL 包含不允许的凭据、查询参数或片段。");
    }
    if (apiBase && ["http:", "https:"].includes(url.protocol) && url.host === "mineru.net") {
      return new URL("https://mineru.net");
    }
    let loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d+){3}$/.test(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
      throw new Error("MinerU 服务必须使用 HTTPS，仅本机服务可用 HTTP。");
    }
    return url;
  },

  buildMinerUArgs(pdfPath, outputRoot, { command, backend, lang, extraArgs }) {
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

  runShell(commandLine, signal) {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      let shell = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      shell.initWithPath(Zotero.isWin ? "C:\\Windows\\System32\\cmd.exe" : (Zotero.isMac ? "/bin/zsh" : "/bin/sh"));

      let args = Zotero.isWin ? ["/d", "/s", "/c", commandLine] : ["-lc", commandLine];
      let process = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
      process.init(shell);
      function stop() {
        try { if (process.isRunning) process.kill(); }
        catch (err) { Zotero.logError(err); }
        reject(signal.reason);
      }
      process.runwAsync(args, args.length, {
        observe(subject, topic) {
          if (topic !== "process-finished" && topic !== "process-failed") {
            return;
          }
          signal?.removeEventListener("abort", stop);
          if (signal?.aborted) { reject(signal.reason); return; }
          let exitValue = subject.QueryInterface(Ci.nsIProcess).exitValue;
          if (topic === "process-finished" && exitValue === 0) {
            resolve();
          }
          else {
            reject(new Error(`MinerU 命令执行失败，退出码：${exitValue}`));
          }
        }
      });
      signal?.addEventListener("abort", stop, { once: true });
    });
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

var MinerUCallbacks = {
  path: "/mineru-reader/callback",
  enabledPref: "extensions.zotero-mineru-md.callbackEnabled",
  batches: new Map(),

  readSettings(pref) {
    if (!pref("callbackEnabled")) return null;
    let url;
    try { url = new URL(String(pref("callbackURL") || "").trim()); }
    catch (_) { throw new Error("请填写回调的公开 HTTPS 地址。"); }
    if (url.protocol !== "https:" || url.username || url.password || /[?#]/.test(url.href)
      || url.hostname === "[::1]" || /^127\./.test(url.hostname) || /(^|\.)localhost\.?$/i.test(url.hostname)) {
      throw new Error("回调需要公开的 HTTPS 地址，请移除凭据、查询参数和片段。");
    }
    let uid = String(pref("callbackUID") || "").trim();
    if (!uid) throw new Error("请填写 MinerU 个人中心的用户 UID，以验证回调签名。");
    let seed = String(pref("callbackSeed") || "");
    if (seed && !/^[a-zA-Z0-9_]{1,64}$/.test(seed)) {
      throw new Error("回调 seed 最多 64 位，仅可含英文字母、数字和下划线。");
    }
    return Object.freeze({ url: url.href, uid, seed });
  },

  forUpload(settings) {
    if (!settings || !Zotero.Prefs.get(this.enabledPref, true)) return null;
    let endpoints = Zotero.Server?.Endpoints;
    if (!endpoints) {
      Zotero.debug("MinerU Reader: 本机回调端点不可用，继续轮询。");
      return null;
    }
    if (!this.endpoint) {
      if (endpoints[this.path]) throw new Error("Zotero 的 MinerU 回调路径已被占用。");
      this.endpoint = class {
        supportedMethods = ["POST"];
        supportedDataTypes = ["application/json"];
        init({ data }) { return MinerUCallbacks.receive(data); }
      };
      endpoints[this.path] = this.endpoint;
      this.observer = Zotero.Prefs.registerObserver(this.enabledPref, enabled => {
        if (!enabled) this.close();
      }, true);
    }
    let seed = settings.seed || crypto.randomUUID().replace(/-/g, "");
    return { ...settings, seed, endpoint: this.endpoint };
  },

  track(batchID, files, callback) {
    // An allocation response may arrive after the user has disabled callbacks.
    if (!callback || !batchID || callback.endpoint !== this.endpoint) return;
    if (this.batches.has(batchID)) throw new Error("MinerU 返回了重复的活动 batch_id。");
    this.batches.set(batchID, {
      uid: callback.uid, seed: callback.seed, files: new Set(files.map(file => file.data_id)),
      receipts: new Set(), pending: false, wake: null
    });
  },

  async receive(data) {
    if (typeof data?.content !== "string" || data.content.length > 1024 * 1024
      || typeof data.checksum !== "string" || !/^[a-f\d]{64}$/i.test(data.checksum)) return 400;
    let content;
    try { content = JSON.parse(data.content); }
    catch (_) { return 400; }
    let batch = this.batches.get(content?.batch_id);
    if (!batch) return 404;
    let checksum = data.checksum.toLowerCase();
    let signed = new TextEncoder().encode(batch.uid + batch.seed + data.content);
    let digest = new Uint8Array(await crypto.subtle.digest("SHA-256", signed));
    let difference = 0;
    for (let i = 0; i < digest.length; i++) {
      difference |= digest[i] ^ parseInt(checksum.slice(2 * i, 2 * i + 2), 16);
    }
    if (difference) return 403;
    if (batch !== this.batches.get(content.batch_id)) return 404;
    let results = content.extract_result ?? [content];
    if (!Array.isArray(results) || !results.length || !results.every(row => batch.files.has(row?.data_id))) return 400;
    if (batch.receipts.has(checksum)) return 200;
    batch.receipts.add(checksum);
    if (batch.wake) batch.wake();
    else batch.pending = true;
    return 200;
  },

  finish(batchID) {
    let batch = this.batches.get(batchID);
    if (!batch) return;
    this.batches.delete(batchID);
    batch.wake?.();
  },

  close() {
    for (let id of this.batches.keys()) this.finish(id);
    if (!this.endpoint) return;
    if (Zotero.Server?.Endpoints?.[this.path] === this.endpoint) delete Zotero.Server.Endpoints[this.path];
    Zotero.Prefs.unregisterObserver(this.observer);
    this.endpoint = null;
  }
};

function startup(data, reason) {
  return MinerUMarkdown.startup(data, reason);
}

function shutdown(data, reason) {
  MinerUMarkdown.shutdown(reason !== APP_SHUTDOWN);
}

function install() {}
function uninstall() {}

function onMainWindowLoad(data) {
  MinerUMarkdown.onMainWindowLoad(data);
}

function onMainWindowUnload(data) {
  MinerUMarkdown.onMainWindowUnload(data);
}
