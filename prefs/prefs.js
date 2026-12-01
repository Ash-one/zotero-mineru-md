window.MinerUMarkdownPrefs = {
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
  },
  updateMode() {
    let local = document.getElementById("mineru-mode").value === "local";
    document.getElementById("mineru-local").hidden = !local;
    document.getElementById("mineru-remote").hidden = local;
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
