// SPDX-License-Identifier: GPL-3.0-only
const assert = require("node:assert/strict");
const { createHash, webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const prefix = "extensions.zotero-mineru-md.";
const prefs = new Map();
let observer, notice;
const scope = {
  URL, crypto: webcrypto, TextEncoder, setTimeout, clearTimeout,
  Services: {
    prompt: { confirm: (_win, _title, message) => { notice = message; return false; } },
    obs: { notifyObservers() {} }
  },
  Zotero: {
    Server: { Endpoints: {} },
    Libraries: { get: () => ({ editable: true, filesEditable: true }) },
    File: { pathToFile: () => ({ isFile: () => true, isReadable: () => true }) },
    Prefs: {
      get: key => prefs.get(key.slice(prefix.length)),
      registerObserver: (key, handler, global) => {
        assert.equal(key, prefix + "callbackEnabled");
        assert.equal(global, true);
        observer = handler;
        return handler;
      },
      unregisterObserver: handler => { assert.equal(handler, observer); observer = null; }
    }
  }
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../bootstrap.js"), "utf8"), scope);
const { MinerUMarkdown: plugin, MinerUCallbacks: callbacks } = scope;
const get = key => prefs.get(key);
const makePayload = (callback, content) => ({
  content, checksum: createHash("sha256").update(callback.uid + callback.seed + content, "utf8").digest("hex")
});
const result = (batch_id, ids) => JSON.stringify({
  batch_id, extract_result: ids.map(data_id => ({ data_id, state: "done", file_name: "中文 论文.pdf" }))
}, null, 2);
const files = [{ data_id: "paper1" }, { data_id: "paper2" }];
const wait = (batchID, ms = 5000, signal) => plugin.waitForBatchPoll(batchID, ms, signal);

async function check() {
  assert.equal(callbacks.readSettings(get), null);
  assert.equal(callbacks.forUpload(null), null);
  assert.equal(Object.keys(scope.Zotero.Server.Endpoints).length, 0);

  prefs.set("callbackEnabled", true);
  prefs.set("callbackUID", "user-42");
  for (let value of ["", "not a URL", "http://callback.example/hook", "https://127.0.0.1/hook",
    "https://login@callback.example/hook", "https://callback.example/?key=secret", "https://callback.example/#x"]) {
    prefs.set("callbackURL", value);
    assert.throws(() => callbacks.readSettings(get), /HTTPS/);
  }
  prefs.set("callbackURL", "https://callback.example/hook");
  prefs.set("callbackUID", "");
  assert.throws(() => callbacks.readSettings(get), /UID/);
  prefs.set("callbackUID", "user-42");
  for (const seed of ["a-b", "a".repeat(65)]) {
    prefs.set("callbackSeed", seed);
    assert.throws(() => callbacks.readSettings(get), /seed/);
  }
  prefs.set("callbackSeed", "");
  prefs.set("apiToken", "test-token");
  plugin.getPDFAttachment = async item => item;
  await plugin.convertSelected({ AbortController, ZoteroPane: { getSelectedItems: () => [{id: 1, libraryID: 1, getFilePathAsync: async () => '/paper.pdf'}] } });
  assert(notice.includes(get("callbackURL")));
  assert.equal(Object.keys(scope.Zotero.Server.Endpoints).length, 0, "cancelled consent leaves no endpoint");

  const config = plugin.readBatchConfig(), first = callbacks.forUpload(config.callback);
  assert.match(first.seed, /^[a-zA-Z0-9_]{1,64}$/);
  assert.notEqual(first.seed, callbacks.forUpload(config.callback).seed);
  prefs.set("callbackSeed", "Test_manual_42");
  const manual = callbacks.forUpload(callbacks.readSettings(get));
  assert.equal(manual.seed, "Test_manual_42");
  callbacks.track("batch-one", files, first);
  callbacks.track("batch-two", files, manual);
  const endpoint = new scope.Zotero.Server.Endpoints[callbacks.path]();
  assert.equal(endpoint.init.length, 1);
  assert.deepEqual(Array.from(endpoint.supportedMethods), ["POST"]);
  assert.deepEqual(Array.from(endpoint.supportedDataTypes), ["application/json"]);
  const deliver = data => endpoint.init({ data });
  const content = result("batch-one", ["paper1", "paper2"]);
  const payload = makePayload(first, content);
  assert.equal(await deliver({ content }), 400);
  assert.equal(await deliver({...payload, content: "{"}), 400);
  assert.equal(await deliver({...payload, content: JSON.stringify(JSON.parse(content))}), 403, "sign original UTF-8, including whitespace");
  assert.equal(await deliver(makePayload(manual, content)), 403, "cannot use another batch's seed");
  assert.equal(await deliver(makePayload(first, result("batch-one", ["paper1", "other"]))), 400);
  assert.equal(await deliver(makePayload(first, result("unknown", ["paper1"]))), 404);
  assert.equal(callbacks.batches.get("batch-one").pending, false);

  assert.deepEqual(await Promise.all([deliver(payload), deliver(payload)]), [200, 200]);
  assert(callbacks.batches.get("batch-one").pending, "notification arriving before wait is retained");
  await wait("batch-one");
  assert.equal(callbacks.batches.get("batch-one").pending, false);
  assert.equal(await deliver(payload), 200);
  assert.equal(callbacks.batches.get("batch-one").pending, false, "replay causes no new wake");
  const waiting = wait("batch-two");
  assert.equal(await deliver(makePayload(manual, result("batch-two", ["paper1"]))), 200);
  await waiting;
  await wait("batch-one", 1); // unreachable callback falls back to the normal interval
  const controller = new AbortController();
  const cancelled = wait("batch-one", 5000, controller.signal);
  controller.abort(new Error("stopped"));
  await assert.rejects(cancelled, /stopped/);
  assert.equal(callbacks.batches.get("batch-one").wake, null);

  const verifying = deliver(makePayload(first, result("batch-one", ["paper2"])));
  callbacks.finish("batch-one");
  assert.equal(await verifying, 404, "discard if batch ends during the asynchronous digest");
  assert.equal(await deliver(payload), 404);
  const pending = wait("batch-two");
  prefs.set("callbackEnabled", false);
  observer(false);
  await pending;
  assert.equal(observer, null);
  assert.equal(scope.Zotero.Server.Endpoints[callbacks.path], undefined);
  assert.equal(callbacks.batches.size, 0);
  assert.equal(callbacks.forUpload(config.callback), null);
  callbacks.track("late-response", files, manual);
  assert.equal(callbacks.batches.size, 0, "retired endpoint cannot register a late allocation");

  prefs.set("callbackEnabled", true);
  callbacks.forUpload(config.callback);
  plugin.shutdown(false);
  assert.equal(observer, null);
  assert.equal(scope.Zotero.Server.Endpoints[callbacks.path], undefined);
  console.log("PASS: consent, callback settings, seeds, UTF-8 signatures, batch/file association, replay, early wake, timeout, cancellation and shutdown");
}
check().catch(error => { console.error(error); process.exitCode = 1; });
