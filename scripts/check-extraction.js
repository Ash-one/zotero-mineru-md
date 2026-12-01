const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const scope = { Ci: { nsIFile: { DIRECTORY_TYPE: 1 } } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../bootstrap.js'), 'utf8'), scope);
let nodes;
function file(value) {
  return {
    path: value,
    clone() { return file(this.path); },
    append(part) { this.path += '/' + part; },
    exists() { return nodes.has(this.path); },
    isSymlink() { return nodes.get(this.path) === 'symlink'; },
    isDirectory() { return nodes.get(this.path) === 'directory'; },
    create() { nodes.set(this.path, 'directory'); },
    remove() { nodes.delete(this.path); },
    normalize() {
      if (!this.exists()) throw Error('NS_ERROR_FILE_NOT_FOUND');
    }
  };
}
function extract(entries) {
  let index = 0;
  scope.MinerUMarkdown.extractZipTree({
    findEntries: () => ({ hasMore: () => index < entries.length, getNext: () => entries[index++] }),
    getEntry: name => ({ realSize: 1, permissions: 0o100644, isDirectory: name.endsWith('/') }),
    extract: (_, target) => nodes.set(target.path, 'file')
  }, file('/output'));
}
nodes = new Map([['/output', 'directory']]);
assert.throws(() => file('/output/missing.md').normalize(), /NS_ERROR_FILE_NOT_FOUND/);
extract(['full.md', 'nested/images/figure.jpg']);
assert.equal(nodes.get('/output/full.md'), 'file');
assert.equal(nodes.get('/output/nested/images/figure.jpg'), 'file');
for (const entry of ['../escape.md', '/escape.md', 'C:/escape.md', 'x\\escape.md']) {
  assert.throws(() => extract([entry]), /不安全/);
}
nodes.set('/output/link', 'symlink');
assert.throws(() => extract(['link/escape.md']), /符号链接/);
assert.equal(nodes.has('/output/link/escape.md'), false);
console.log('PASS: new-file extraction, implicit directories, traversal and symlink guards');
