window.MinerUMarkdownPrefs = {
  queueTopic: "zotero-mineru-md-queue-changed",
  stateLabels: {
    waiting: "等待中", running: "处理中", saved: "已保存",
    failed: "失败", partial: "部分保存", cancelled: "已取消"
  },
  init() {
    this.status = document.getElementById("zotero-mineru-md-save-status");
    let icon = document.getElementById("mineru-pref-icon");
    let pane = Zotero.PreferencePanes.pluginPanes.find(pane => pane.pluginID === "zotero-mineru-md@example.com");
    if (pane?.image) icon.src = pane.image;
    for (let input of document.querySelectorAll(".mineru-pane [data-pref]")) {
      let value = Zotero.Prefs.get(input.dataset.pref, true);
      if (input.type === "checkbox") input.checked = !!value;
      else input.value = value ?? "";
      input.addEventListener("change", () => this.saveInput(input));
      if (input.tagName.toLowerCase() === "input") input.addEventListener("input", () => this.saveInput(input));
    }
    document.getElementById("mineru-toggle-token").addEventListener("click", event => {
      let token = document.getElementById("mineru-apiToken");
      let visible = token.type === "password";
      token.type = visible ? "text" : "password";
      event.target.textContent = visible ? "隐藏" : "显示";
      event.target.setAttribute("aria-label", visible ? "隐藏 API Token" : "显示 API Token");
      event.target.setAttribute("aria-pressed", String(visible));
    });
    this.updateMode();
    this.queueList = document.getElementById("mineru-queue-list");
    this.queueList.addEventListener("click", event => this.retryAttachments(event));
    this.queueObserver = () => {
      if (this.queueFrame) return;
      this.queueFrame = window.requestAnimationFrame(() => {
        this.queueFrame = null;
        this.renderQueue();
      });
    };
    Services.obs.addObserver(this.queueObserver, this.queueTopic);
    this.renderQueue();
  },
  unload() {
    if (this.queueObserver) Services.obs.removeObserver(this.queueObserver, this.queueTopic);
    window.cancelAnimationFrame(this.queueFrame);
    this.queueObserver = null;
    this.queueList = null;
    clearTimeout(this.statusTimer);
  },
  renderQueue() {
    const { mode, jobs } = Zotero.MinerUReaderQueue?.getSnapshot() ?? { mode: null, jobs: [] };
    const counts = new Map();
    const list = this.queueList;
    const template = document.getElementById("mineru-queue-row");
    while (list.children.length > jobs.length) list.lastElementChild.remove();
    for (const [index, job] of jobs.entries()) {
      counts.set(job.state, (counts.get(job.state) || 0) + 1);
      let row = list.children[index];
      if (!row) {
        row = template.content.firstElementChild.cloneNode(true);
        list.appendChild(row);
      }
      const [heading, detail, retry] = row.children;
      const label = this.stateLabels[job.state];
      if (row.dataset.jobId !== String(job.id) || heading.firstElementChild.textContent !== job.title) {
        row.dataset.jobId = job.id;
        heading.firstElementChild.textContent = job.title;
      }
      if (job.retryLabel && retry.textContent !== job.retryLabel) retry.textContent = job.retryLabel;
      if (job.retryable) retry.setAttribute("aria-label", `为《${job.title}》${job.retryLabel}`);
      if (heading.lastElementChild.textContent !== label) heading.lastElementChild.textContent = label;
      const description = job.detail === label ? "" : job.detail;
      if (detail.textContent !== description) detail.textContent = description;
      retry.hidden = !job.retryable;
    }
    let text = "暂无转换任务";
    if (jobs.length) {
      const parts = [`${mode === "local" ? "本地" : "云端"} · 共 ${jobs.length} 篇`];
      for (const [state, label] of Object.entries(this.stateLabels)) {
        if (counts.has(state)) parts.push(`${label} ${counts.get(state)}`);
      }
      text = parts.join(" · ");
    }
    const summary = document.getElementById("mineru-queue-summary");
    if (summary.textContent !== text) summary.textContent = text;
  },
  async retryAttachments(event) {
    const button = event.target.closest("button");
    if (!button || button.disabled) return;
    const row = button.closest("li");
    const jobId = row.dataset.jobId;
    button.disabled = true;
    try {
      await Zotero.MinerUReaderQueue.retryAttachments(Number(jobId));
    }
    catch (err) {
      Zotero.logError(err);
      if (this.queueList && row.dataset.jobId === jobId) {
        row.querySelector(".mineru-job-detail").textContent = err.message || String(err);
      }
    }
    finally {
      button.disabled = false;
    }
  },
  updateMode() {
    let local = document.getElementById("mineru-mode").value === "local";
    document.getElementById("mineru-local").hidden = !local;
    document.getElementById("mineru-remote").hidden = local;
    document.getElementById("mineru-callback-settings").hidden = !document.getElementById("mineru-callbackEnabled").checked;
  },
  saveInput(input) {
    if (!input.checkValidity()) {
      this.status.textContent = "请填写有效的设置值";
      return;
    }
    let value = input.type === "checkbox" ? input.checked : input.value;
    if (input.type === "number") {
      if (!value) return;
      value = Number(value);
    }
    Zotero.Prefs.set(input.dataset.pref, value, true);
    this.updateMode();
    this.status.textContent = "已保存";
    clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => { this.status.textContent = "设置自动保存"; }, 1500);
  }
};
