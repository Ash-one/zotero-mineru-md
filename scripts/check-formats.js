const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function checkFormats() {
  const prefs = new Map();
  const imports = [];
  const attempts = [];
  let rejectWord = false;
  const scope = {
    PathUtils: path.posix, URL,
    Services: {obs: {notifyObservers() {}}},
    IOUtils: {async makeDirectory() {}, async writeUTF8() {}},
    Zotero: {
      getMainWindow: () => ({AbortController}), logError() {}, Prefs: {get: key => prefs.get(key)},
      Items: {get: () => ({getField: () => '示例: Example 2.0'})},
      File: {getValidFileName: title => title.replace(/:/g, '')},
      Attachments: {async importFromFile(attachment) {
        attempts.push(attachment);
        if (rejectWord && attachment.title.endsWith('Word')) throw Error('disk full');
        imports.push(attachment);
      }}
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../bootstrap.js'), 'utf8'), scope);
  const plugin = scope.MinerUMarkdown;
  let request;
  plugin.requestJSON = async (_url, options) => { request = options.body; return {data: {}}; };
  for (const [word, tex, expected] of [
    [false, false, ['html']], [true, false, ['html', 'docx']],
    [false, true, ['html', 'latex']], [true, true, ['html', 'docx', 'latex']]
  ]) {
    prefs.set('extensions.zotero-mineru-md.attachDocx', word);
    prefs.set('extensions.zotero-mineru-md.attachLatex', tex);
    const snapshot = plugin.readBatchConfig();
    prefs.set('extensions.zotero-mineru-md.attachDocx', !word);
    prefs.set('extensions.zotero-mineru-md.attachLatex', !tex);
    await plugin.createUploadBatch([{name:'paper.pdf',data_id:'id',is_ocr:false}], snapshot);
    assert.deepEqual([...request.extra_formats], expected);
  }
  prefs.set('extensions.zotero-mineru-md.mode', 'local');
  prefs.set('extensions.zotero-mineru-md.attachDocx', true);
  prefs.set('extensions.zotero-mineru-md.attachLatex', true);
  assert.ok(!plugin.readBatchConfig().attachDocx && !plugin.readBatchConfig().attachLatex);

  // Use the same archive-member lookup as a downloaded result.
  let members = [];
  const reader = {
    open() {}, close() {},
    findEntries() { let i = 0; return {hasMore: () => i < members.length, getNext: () => members[i++]}; }
  };
  scope.Ci = {nsIFile: {DIRECTORY_TYPE: 1}, nsIZipReader: {}};
  scope.Cc = {
    '@mozilla.org/file/local;1': {createInstance: () => ({initWithPath(name) { this.path = name; }, createUnique() {}})},
    '@mozilla.org/libjar/zip-reader;1': {createInstance: () => reader}
  };
  plugin.extractZipTree = () => {};
  let conversions = 0;
  plugin.downloadResultZip = async () => {
    conversions++;
    return '/job/parse.zip';
  };
  plugin.createStandaloneHTML = async () => '/job/paper-assets/mineru-reader.html';
  const projects = [];
  plugin.packLocalZip = async (root, output, _signal, omit) => {
    projects.push(members.filter(entry => !omit.includes(path.posix.join(root, entry))));
  };
  const attachment = {libraryID: 1, parentItemID: 2, key: 'PDFKEY', getFilePathAsync: async () => '/paper.pdf'};
  const config = {mode: 'remote', attachDocx: true, attachLatex: true, attachZip: true, outputDir: '/job'};
  const convert = () => plugin.convertAttachment({}, {}, attachment, () => {}, config, new AbortController().signal, {outputRoot:'/job', zipURL:'https://example.test/parse.zip'});
  members = ['full.md', 'full.html', 'docx/full.docx', 'latex/main.tex', 'images/figure.png', 'latex/layout.sty'];
  rejectWord = true;
  let pending = await convert();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].label, 'Word');
  assert.match(pending[0].error, /disk full/);
  assert.deepEqual(projects[0], ['latex/main.tex', 'images/figure.png', 'latex/layout.sty']);
  assert.ok(imports.every(item => item.parentItemID === 2 && item.libraryID === 1));
  assert.deepEqual(imports.map(item => item.contentType), ['text/html', 'application/zip', 'application/zip']);
  plugin.jobs = [{id: 1, state: 'partial', pending}];
  assert.equal(plugin.getQueueSnapshot().jobs[0].retryLabel, '补存 Word');
  rejectWord = false;
  await Promise.all([plugin.retryAttachments(1), plugin.retryAttachments(1)]);
  assert.equal(plugin.jobs[0].state, 'saved');
  assert.equal(conversions, 1);
  assert.equal(projects.length, 1);
  assert.equal(imports.length, 4);
  assert.deepEqual(imports.map(item => item.fileBaseName + path.extname(item.file)),
    ['示例 Example 2.0.html', '示例 Example 2.0 - MinerU.zip', '示例 Example 2.0 - LaTeX.zip', '示例 Example 2.0.docx']);
  assert.equal(imports.at(-1).file, '/job/paper-assets/docx/full.docx');
  assert.equal(imports.at(-1).contentType, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');

  members = ['full.md', 'full.docx'];
  rejectWord = true;
  pending = await convert();
  assert.deepEqual(Array.from(pending, item => item.label), ['Word', 'LaTeX']);
  assert.match(plugin.describePending(pending), /LaTeX 未保存：解析结果包未包含此格式/);
  plugin.jobs = [{id: 2, state: 'partial', pending}];
  rejectWord = false;
  const attemptsBeforeRetry = attempts.length;
  await plugin.retryAttachments(2);
  assert.equal(attempts.length, attemptsBeforeRetry + 1);
  assert.equal(plugin.jobs[0].state, 'partial');
  assert.equal(plugin.getQueueSnapshot().jobs[0].retryable, false);
  assert.equal(conversions, 2);
  members = ['full.md', 'main.tex', 'images/figure.png'];
  pending = await convert();
  assert.deepEqual(Array.from(pending, item => item.label), ['Word']);
  assert.deepEqual(projects.at(-1), ['main.tex', 'images/figure.png']);
}
checkFormats().then(() => console.log('PASS: cloud export choices, relative LaTeX assets and per-format retry'))
  .catch(error => { console.error(error); process.exitCode = 1; });
