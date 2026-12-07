const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
async function checkQueue(mode, configured, expected, { failure = false, cancel = false, approve = true } = {}) {
  const rows = [], calls = [], alerts = [], confirmations = [];
  const items = Array.from({length:12}, (_, i) => ({id:i+1,libraryID:1,getFilePathAsync:async()=>`/docs/${i+1}.pdf`,getField:()=>`PDF ${i+1}`}));
  const prefs = new Map([['extensions.zotero-mineru-md.mode',mode],['extensions.zotero-mineru-md.concurrency',configured]]);
  prefs.set('extensions.zotero-mineru-md.apiToken','original-token');
  let active = 0, peak = 0, headline;
  const scope = {
    URL, Services:{obs:{notifyObservers(){}},prompt:{confirm:(_,__,message)=>{confirmations.push(message);return approve;}}},
    Zotero:{File:{pathToFile:()=>({isFile:()=>true,isReadable:()=>true})},Prefs:{get:k=>prefs.get(k)},Libraries:{get:()=>({editable:true,filesEditable:true})},logError(){},
      ProgressWindow:function() {
        this.changeHeadline=text=>headline=text;
        this.show=this.close=this.startCloseTimer=()=>{};
        this.ItemProgress=function(_,text){ rows.push(this);this.text=text;this.setText=text=>this.text=text;this.setProgress=()=>{};this.setError=()=>this.error=true; };
      }}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../bootstrap.js'),'utf8'),scope);
  const plugin=scope.MinerUMarkdown;
  plugin.getPDFAttachment=async item=>item;
  plugin.createOutputDirectory=async()=>'/tmp/job';
  plugin.writeConversionLog=async()=>{};
  plugin.uploadFile=async()=>{};
  let files;
  plugin.createUploadBatch=async descriptors=>{
    files=descriptors;
    return {batch_id:'batch',file_urls:descriptors.map(x=>'https://upload.test/'+x.data_id)};
  };
  plugin.requestJSON=async()=>({data:{extract_result:files.map(x=>({data_id:x.data_id,state:'done',full_zip_url:'https://download.test/a'}))}});
  plugin.alert=(_,title,text)=>alerts.push(text);
  plugin.convertAttachment=async (_,item,attachment,update,config,signal)=>{
    assert.equal(rows.length,12,'all jobs visible before first starts');
    assert.equal(item.id,attachment.id);
    calls.push(item.id);active++;peak=Math.max(peak,active);
    update('processing');
    assert.equal(config.mode,mode);
    if(mode==='remote') {
      assert.equal(config.baseURL,'https://mineru.net');
      assert.equal(config.token,'original-token');
    }
    prefs.set('extensions.zotero-mineru-md.mode',mode==='remote'?'local':'remote');
    prefs.set('extensions.zotero-mineru-md.apiBaseURL','https://changed.test');
    prefs.set('extensions.zotero-mineru-md.apiToken','changed-token');
    const snapshot=plugin.getQueueSnapshot();
    assert.equal(snapshot.mode,mode);
    assert.equal(snapshot.jobs.length,12);
    assert.equal(snapshot.jobs.find(job=>job.id===item.id).state,'running');
    assert.ok(!JSON.stringify(snapshot).includes('token'));
    if(cancel && calls.length===1) plugin.shutdown(false);
    await new Promise(resolve=>setTimeout(resolve,2));
    active--;
    signal.throwIfAborted();
    if(failure && item.id===2)throw Error('sample failure');
  };
  const win={AbortController,ZoteroPane:{getSelectedItems:()=>[...items,items[0]]}};
  const running=plugin.convertSelected(win);
  await plugin.convertSelected(win);
  await running;
  assert.equal(confirmations.length,mode==='remote'?1:0);
  if(mode==='remote') assert.match(confirmations[0],/https:\/\/mineru.net/);
  if(!approve) {
    assert.equal(calls.length,0);
    assert.equal(rows.length,0);
    assert.equal(plugin.getQueueSnapshot().jobs.length,0);
    return;
  }
  if(cancel) {
    assert.equal(calls.length,1);
    assert.equal(alerts.length,0);
    assert.equal(plugin.getQueueSnapshot().jobs.length,0);
    return;
  }
  assert.equal(peak,expected,'configured concurrency respected');
  assert.equal(calls.length,12,'each selected PDF processed once');
  assert.equal(new Set(calls).size,12,'duplicate selections merged');
  assert.equal(active,0);
  assert.equal(plugin.busy,false);
  assert.equal(headline,`MinerU · 完成 ${failure?11:12}/12`);
  assert.equal(rows.filter(row=>row.error).length,failure?1:0);
  assert.equal(alerts.length,failure?1:0);
  assert.equal(plugin.getQueueSnapshot().jobs.filter(job=>job.state==='saved').length,failure?11:12);
}
async function checkZipRetry() {
  const imports = [], states = [];
  const win = { AbortController };
  let rejectZip = true, conversions = 0, abortBeforeImport = false;
  const scope = {
    PathUtils: path.posix,
    IOUtils: {makeDirectory: async()=>{}, writeUTF8: async()=>{}},
    Services: {obs:{notifyObservers(){ states.push(plugin.getQueueSnapshot()); }}},
    Zotero: {
      getMainWindow: ()=>win, logError(){},
      File:{getValidFileName:title=>title},
      Prefs:{get:()=>{ throw Error('unexpected live preference read'); }},
      Attachments:{async importFromFile({contentType, fileBaseName}) {
        if (contentType === 'text/html') assert.equal(fileBaseName, '文献');
        if (contentType === 'application/zip' && rejectZip) throw Error('disk full');
        imports.push(contentType);
      }}
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../bootstrap.js'),'utf8'),scope);
  const plugin = scope.MinerUMarkdown;
  const controller = new AbortController();
  plugin.convertWithLocalCLI = async()=>{
    conversions++;
    return {zipPath:'/result/result.zip', markdownPath:'/result/full.md', root:'/result'};
  };
  plugin.createStandaloneHTML = async()=>{
    if (abortBeforeImport) controller.abort();
    return '/result/read.html';
  };
  const attachment = {libraryID:1, key:'PDFKEY', getFilePathAsync:async()=>'/文献.pdf',getField:()=>'PDF'};
  const convert = () => plugin.convertAttachment(win,{isRegularItem:()=>false},attachment,()=>{},
    {mode:'local',attachZip:true,outputDir:'/result'},controller.signal);
  const partial = await convert();
  assert.match(partial[0].error,/disk full/);
  assert.deepEqual(imports,['text/html']);
  plugin.jobs = [{id:1,title:'文献',state:'partial',detail:plugin.describePending(partial),pending:partial}];
  assert.equal(plugin.getQueueSnapshot().jobs[0].retryLabel,'补存 ZIP');
  await plugin.retryAttachments(1);
  assert.equal(plugin.getQueueSnapshot().jobs[0].retryable,true);
  rejectZip = false;
  await Promise.all([plugin.retryAttachments(1),plugin.retryAttachments(1)]);
  assert.deepEqual(imports,['text/html','application/zip']);
  assert.equal(conversions,1);
  assert.equal(states.at(-1).jobs[0].state,'saved');
  assert.equal(states.at(-1).jobs[0].retryable,false);
  abortBeforeImport = true;
  await assert.rejects(convert(),{name:'AbortError'});
  assert.deepEqual(imports,['text/html','application/zip']);

  const root = '/result/assets', temp = '/result/mineru-pack.tmp';
  const localZip = {contentType:'application/zip',path:'/result/doc.zip',packFrom:root,libraryID:1,parentID:2,title:'文献'};
  const entries = [], removed = [], moved = [];
  let status = 1, closed = 0, stopPacking = null;
  scope.PathUtils = {parent:path.posix.dirname};
  scope.Components = {isSuccessCode: code => code === 0};
  scope.IOUtils.createUniqueFile = async () => temp;
  scope.IOUtils.getChildren = async dir => (dir === root
    ? ['full.md','images','.scratch','linked','hidden'] : ['图.png']).map(name => dir + '/' + name);
  scope.IOUtils.remove = async name => removed.push(name);
  scope.IOUtils.move = async (from, to) => moved.push([from, to]);
  scope.Zotero.File = {pathToFile(name) {
    const leafName = path.posix.basename(name);
    return {leafName, isDirectory:()=>leafName === 'images', isFile:()=>true,
      isSymlink:()=>leafName === 'linked', isHidden:()=>leafName === 'hidden'};
  }};
  scope.Ci = {nsIZipWriter:{COMPRESSION_DEFAULT:6}};
  scope.Cc = {'@mozilla.org/zipwriter;1':{createInstance:()=>({
    open() { entries.length = 0; },
    addEntryFile(name,_level,_file,queue) { assert.equal(queue,true); entries.push(name); },
    processQueue(observer) { stopPacking?.abort(); observer.onStopRequest(null,status); },
    close() { closed++; }
  })}};
  const packSignal = new AbortController().signal;
  await assert.rejects(plugin.saveOutput(localZip,packSignal),/写入 ZIP 失败/);
  assert.deepEqual(entries,['full.md','images/图.png']);
  assert.deepEqual(removed,[temp]);
  assert.equal(localZip.packFrom,root);
  status = 0;
  stopPacking = new AbortController();
  await assert.rejects(plugin.saveOutput(localZip,stopPacking.signal),{name:'AbortError'});
  assert.deepEqual(removed,[temp,temp]);
  assert.deepEqual(moved,[]);
  assert.deepEqual(imports,['text/html','application/zip']);
  stopPacking = null;
  await plugin.saveOutput(localZip,packSignal);
  assert.equal(closed,3);
  assert.deepEqual(moved,[[temp,localZip.path]]);
  assert.equal(localZip.packFrom,null);
  assert.deepEqual(imports,['text/html','application/zip','application/zip']);
}
(async()=>{
  await checkQueue('remote',undefined,3,{failure:true});
  await checkQueue('remote',1,1);
  await checkQueue('remote',5,5);
  await checkQueue('remote',100,10);
  await checkQueue('local',8,1);
  await checkQueue('remote',1,1,{cancel:true});
  await checkQueue('remote',1,0,{approve:false});
  await checkZipRetry();
  console.log('PASS: queue, privacy across preference changes, shutdown, ZIP-only retry and cancellation before import');
})().catch(error=>{console.error(error);process.exitCode=1});
