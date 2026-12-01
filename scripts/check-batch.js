const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

async function checkBatch() {
  const count = 203;
  const concurrency = 3;
  const rows = [], confirmations = [], groups = new Map(), saved = new Set();
  const items = Array.from({ length: count }, (_, i) => {
    const id = i + 1;
    const libraryID = id === 1 ? 10 : id === 2 ? 20 : (id % 2) + 1;
    return {
      id, libraryID, key: 'PDF' + Math.floor(i / 2), attachmentFilename: 'same.pdf', getField: () => 'PDF',
      getFilePathAsync: async () => `/library-${libraryID}/${id}/same.pdf`
    };
  });
  const config = { mode: 'remote', baseURL: 'https://mineru.net', token: 'test-only', concurrency,
    isOCR: true, pollIntervalSeconds: 5, maxPolls: 2 };
  const scope = {
    URL,
    Services: { obs: { notifyObservers() {} }, prompt: { confirm(_, __, message) { confirmations.push(message); return true; } } },
    Zotero: {
      Libraries: { get: libraryID => ({ editable: libraryID !== 10, filesEditable: libraryID !== 20 }) },
      File: { pathToFile: file => ({ isFile: () => true, isReadable: () => !file.includes('/3/') }) },
      logError() {},
      ProgressWindow: function () {
        this.changeHeadline = this.show = this.startCloseTimer = () => {};
        this.ItemProgress = function () {
          rows.push(this);
          this.setError = this.setText = this.setProgress = () => {};
        };
      }
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../bootstrap.js'), 'utf8'), scope);
  const plugin = scope.MinerUMarkdown;
  const alerts = [], requestedIDs = new Set(), signed = new Map();
  const log = new Map();
  let active = 0, peak = 0, gets = 0, delays = 0;
  async function transfer(fn) {
    active++;
    peak = Math.max(peak, active);
    try {
      await new Promise(resolve => setImmediate(resolve));
      return fn();
    }
    finally { active--; }
  }
  plugin.readBatchConfig = () => config;
  plugin.getPDFAttachment = async item => item;
  plugin.alert = (_, __, detail) => alerts.push(detail);
  plugin.createOutputDirectory = async attachment => '/output/' + attachment.id;
  plugin.writeConversionLog = async (out, events) => log.set(out, [...events]);
  plugin.waitForBatchPoll = async (_, ms) => {
    assert.equal(ms, 5000);
    delays++;
    await new Promise(resolve => setImmediate(resolve));
  };
  plugin.requestJSON = async (url, { method, body, config: snapshot }) => {
    assert.equal(snapshot, config);
    if (method === 'POST') {
      assert.equal(url, '/api/v4/file-urls/batch');
      const id = String(groups.size + 1);
      assert.equal(body.files.length, 50);
      const sourceIDs = [];
      for (const file of body.files) {
        assert.equal(file.name, 'same.pdf');
        assert.equal(file.is_ocr, true);
        assert.ok(!requestedIDs.has(file.data_id), 'data_id must be unique across all libraries and batches');
        requestedIDs.add(file.data_id);
        const [, library, itemID] = file.data_id.split('-');
        const item = items[Number(itemID) - 1];
        assert.equal(Number(library), item.libraryID);
        sourceIDs.push(item.id);
      }
      assert.deepEqual(sourceIDs, Array.from({ length: 50 }, (_, i) => 4 + (Number(id) - 1) * 50 + i));
      const group = { files: body.files, attempts: new Set(), polls: 0 };
      groups.set(id, group);
      if (id === '1') throw Error('group reservation failed');
      const urls = body.files.map((file, i) => {
        const url = 'https://upload.test/' + file.data_id;
        signed.set(url, { id: sourceIDs[i], group });
        return url;
      });
      return { data: { batch_id: id, file_urls: urls } };
    }
    gets++;
    const id = url.split('/').pop();
    const group = groups.get(id);
    assert.equal(group.attempts.size, group.files.length, 'polling releases every upload slot for the batch');
    const lastPoll = ++group.polls === 2;
    const extract_result = [...group.files].reverse().map((file, i) => {
      const terminal = lastPoll || i % 2 === 0;
      const sourceID = file.data_id.split('-')[2];
      const state = sourceID === '55' ? 'failed' : terminal ? 'done' : 'running';
      return { data_id: file.data_id, state, full_zip_url: 'https://download.test/' + sourceID, err_msg: 'bad PDF' };
    });
    extract_result.unshift({ data_id: 'foreign', state: 'failed' });
    return { data: { extract_result } };
  };
  plugin.uploadFile = (url, pdfPath) => transfer(() => {
    const { id, group } = signed.get(url);
    assert.equal(pdfPath, `/library-${items[id - 1].libraryID}/${id}/same.pdf`);
    group.attempts.add(id);
    if (id === 54) throw Error('upload failed');
  });
  plugin.convertAttachment = (_, item, attachment, update, snapshot, signal, job) => transfer(() => {
    assert.equal(item, attachment);
    assert.equal(job.zipURL, 'https://download.test/' + item.id, 'unordered results follow data_id');
    assert.equal(snapshot, config);
    assert.ok(!signal.aborted && !saved.has(item.id));
    update('保存附件');
    saved.add(item.id);
  });
  await plugin.convertSelected({ AbortController, ZoteroPane: { getSelectedItems: () => [...items, items[0]] } });
  assert.equal(rows.length, count);
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /200 个 PDF/);
  assert.equal(groups.size, 4);
  assert.equal(requestedIDs.size, 200);
  assert.equal(gets, 6, 'two shared snapshots for each of the three accepted groups');
  assert.equal(delays, 3);
  assert.equal(peak, concurrency);
  assert.equal(active, 0);
  assert.equal(saved.size, 148);
  assert.ok(saved.has(203) && !saved.has(54) && !saved.has(55));
  assert.ok(log.get('/output/54').some(line => line.includes('upload failed')));
  assert.equal(alerts.length, 1);
  assert.equal(plugin.getQueueSnapshot().jobs.filter(job => job.state === 'failed').length, 55);
}

checkBatch().then(() => console.log('PASS: 200 PDFs, four batches, shared polling, bounded transfers, disjoint failures and permissions'))
  .catch(err => { console.error(err); process.exitCode = 1; });
