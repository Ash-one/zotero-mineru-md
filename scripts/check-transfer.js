const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const prefs = new Map();
const win = { AbortSignal };
const scope = {
  URL, setTimeout, clearTimeout,
  PathUtils: path.posix,
  Zotero: {
    getMainWindow: () => win, debug() {},
    Prefs: { get: key => prefs.get(key) }
  }
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../bootstrap.js"), "utf8"), scope);
const plugin = scope.MinerUMarkdown;

async function checkRequests() {
  for (const url of ["https://mineru.net/", "mineru.net", "http://mineru.net/old/path"]) {
    assert.equal(plugin.normalizeAPIBaseURL(url), "https://mineru.net");
  }
  assert.equal(plugin.normalizeAPIBaseURL("https://example.org/prefix/"), "https://example.org/prefix");
  for (const host of ["localhost", "127.0.0.2", "[::1]"]) {
    assert.equal(plugin.normalizeAPIBaseURL("http://" + host), "http://" + host);
  }
  for (const url of ["http://127.example.org", "http://remote.test", "ftp://localhost",
    "https://name:password@remote.test", "https://remote.test/?q", "https://remote.test/#hash"]) {
    assert.throws(() => plugin.normalizeAPIBaseURL(url));
  }

  prefs.set("extensions.zotero-mineru-md.apiBaseURL", "https://example.org/prefix");
  prefs.set("extensions.zotero-mineru-md.apiToken", "test-token");
  let config;
  const signal = new AbortController().signal;
  for (const enabled of [false, true]) {
    prefs.set("extensions.zotero-mineru-md.isOCR", enabled);
    config = plugin.readBatchConfig();
    scope.fetch = async (url, options) => {
      assert.equal(url, config.baseURL + "/api/v4/file-urls/batch");
      assert.equal(options.headers.Authorization, "Bearer test-token");
      assert.equal(options.redirect, "error");
      const body = JSON.parse(options.body);
      assert.equal(body.files[0].is_ocr, enabled);
      assert.equal(body.is_ocr, undefined);
      return new Response(JSON.stringify({ code: 0, data: { batch_id: "batch" } }));
    };
    assert.equal((await plugin.createUploadBatch([{name:"论文.pdf",data_id:"doc",is_ocr:config.isOCR}], config, signal)).batch_id, "batch");
  }

  const file = { size: 100, slice(start, end, type) {
    assert.deepEqual([start, end, type], [0, 100, ""]);
    return this;
  } };
  win.File = { createFromFileName: async name => {
    assert.equal(name, "/论文.pdf");
    return file;
  } };
  scope.fetch = async (url, options) => {
    assert.equal(url, "https://objects.test/upload?signature=example");
    assert.equal(options.body, file);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    return new Response(null);
  };
  await plugin.uploadFile("https://objects.test/upload?signature=example", "/论文.pdf", signal);

  const cancel = new AbortController();
  scope.fetch = async (url, options) => {
    assert.equal(url, config.baseURL + "/api/v4/extract-results/batch/b");
    assert.equal(options.headers.Authorization, "Bearer test-token");
    return new Response(JSON.stringify({ code: 0, data: { extract_result: [{ data_id: "d", state: "pending" }] } }));
  };
  await assert.rejects(plugin.pollUploadBatch("b", new Map([["d", {}]]), config, cancel.signal, () => {
    setImmediate(() => cancel.abort(new Error("stopped")));
  }, () => assert.fail("pending job cannot have a result")), /stopped/);
}

async function checkDownloads() {
  const files = new Map();
  const temp = "/job/mineru-download.tmp";
  scope.IOUtils = {
    async createUniqueFile() { files.set(temp, []); return temp; },
    async write(name, chunk, options) {
      assert.equal(options.mode, "append");
      files.get(name).push(...chunk);
    },
    async move(from, to) { files.set(to, files.get(from)); files.delete(from); },
    async remove(name) { files.delete(name); }
  };
  function response(chunks, length, afterRead = () => {}) {
    const pending = chunks.slice();
    scope.fetch = async () => ({
      ok: true, headers: { get: () => length },
      body: { getReader: () => ({
        async read() {
          afterRead();
          return pending.length ? { value: pending.shift(), done: false } : { done: true };
        },
        async cancel() {}, releaseLock() {}
      }) }
    });
  }
  const download = signal => plugin.downloadResultZip("https://objects.test/file.zip", "/job", "result.pdf", signal);
  response([Uint8Array.of(1, 2), Uint8Array.of(3)], null);
  const zip = await download();
  assert.deepEqual(files.get(zip), [1, 2, 3]);
  assert.equal(files.has(temp), false);
  files.clear();
  response([], String(1024 ** 3 + 1));
  await assert.rejects(download(), /1 GiB/);
  response([Uint8Array.of(1), { byteLength: 1024 ** 3 }], null);
  await assert.rejects(download(), /1 GiB/);
  assert.equal(files.size, 0);
  const cancel = new AbortController();
  response([Uint8Array.of(1)], null, () => cancel.abort(new Error("stopped")));
  await assert.rejects(download(cancel.signal), /stopped/);
  assert.equal(files.size, 0);
}

async function checkLocalCommand() {
  const cancel = new AbortController();
  let killed = false;
  const process = {
    init() {}, isRunning: true, kill() { killed = true; },
    runwAsync(args) { assert.equal(args.at(-1), "解析 论文.pdf"); }
  };
  scope.Ci = {};
  scope.Cc = {
    "@mozilla.org/file/local;1": { createInstance: () => ({ initWithPath() {} }) },
    "@mozilla.org/process/util;1": { createInstance: () => process }
  };
  const running = plugin.runShell("解析 论文.pdf", cancel.signal);
  cancel.abort(new Error("stopped"));
  await assert.rejects(running, /stopped/);
  assert.equal(killed, true);
}

(async () => {
  await checkRequests();
  await checkDownloads();
  await checkLocalCommand();
  console.log("PASS: endpoint, OCR, streaming transfers, cancellation and Unicode process arguments");
})().catch(error => { console.error(error); process.exitCode = 1; });
