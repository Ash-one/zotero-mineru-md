const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
async function checkQueue(mode, configured, expected, failure = false) {
  const rows = [], calls = [], alerts = [];
  const items = Array.from({length:12}, (_, i) => ({id:i+1,libraryID:1,getField:()=>`PDF ${i+1}`}));
  const prefs = new Map([['extensions.zotero-mineru-md.mode',mode],['extensions.zotero-mineru-md.concurrency',configured]]);
  let active = 0, peak = 0, headline;
  const scope = {
    Services:{prompt:{confirm:()=>true}},
    Zotero:{Prefs:{get:k=>prefs.get(k)},Libraries:{get:()=>({editable:true,filesEditable:true})},logError(){},
      ProgressWindow:function() {
        this.changeHeadline=text=>headline=text;
        this.show=this.startCloseTimer=()=>{};
        this.ItemProgress=function(_,text){ rows.push(this);this.text=text;this.setText=text=>this.text=text;this.setProgress=()=>{};this.setError=()=>this.error=true; };
      }}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../bootstrap.js'),'utf8'),scope);
  const plugin=scope.MinerUMarkdown;
  plugin.getPDFAttachment=async item=>item;
  plugin.alert=(_,title,text)=>alerts.push(text);
  plugin.convertAttachment=async (_,item,attachment,update)=>{
    assert.equal(rows.length,12,'all jobs visible before first starts');
    assert.equal(item.id,attachment.id);
    calls.push(item.id);active++;peak=Math.max(peak,active);
    update('processing');
    await new Promise(resolve=>setTimeout(resolve,2));
    active--;
    if(failure && item.id===2)throw Error('sample failure');
  };
  const win={ZoteroPane:{getSelectedItems:()=>[...items,items[0]]}};
  const running=plugin.convertSelected(win);
  await plugin.convertSelected(win);
  await running;
  assert.equal(peak,expected,'configured concurrency respected');
  assert.equal(calls.length,12,'each selected PDF processed once');
  assert.equal(new Set(calls).size,12,'duplicate selections merged');
  assert.equal(active,0);
  assert.equal(plugin.busy,false);
  assert.equal(headline,`MinerU · 完成 ${failure?11:12}/12`);
  assert.equal(rows.filter(row=>row.error).length,failure?1:0);
  assert.equal(alerts.length,failure?1:0);
}
(async()=>{
  await checkQueue('remote',undefined,3,true);
  await checkQueue('remote',1,1);
  await checkQueue('remote',5,5);
  await checkQueue('remote',100,10);
  await checkQueue('local',8,1);
  console.log('PASS: default/configured concurrency, upper bound, local serialization, deduplication, failures and busy state');
})().catch(error=>{console.error(error);process.exitCode=1});
