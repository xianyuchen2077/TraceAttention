'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {bindMaterialIPC,allowReaderRequest}=require('../study/material-reader.cjs');
const {renderMarkdown}=require('../renderer/study/material-markdown.js');

const entry={id:'11111111-1111-4111-8111-111111111111',name:'网络课件.pdf',format:'pdf',kind:'pdf',addedAt:10,previewPath:'private-path'};
const sender={mainFrame:{}};
const panel={webContents:sender,isDestroyed:()=>false};
const valid={sender,senderFrame:sender.mainFrame};

function setup(filePaths=['C:\\sensitive\\sample.pdf']){
  const handlers=new Map(),calls=[];
  bindMaterialIPC({
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},
    dialog:{showOpenDialog:async(win,options)=>{calls.push({win,options});return {canceled:!filePaths.length,filePaths};}},
    getPanel:()=>panel,
    library:{
      importFile:async file=>{calls.push(file);return entry;},
      list:async()=>[entry],
      get:async id=>{calls.push({get:id});return entry;}
    },
    openReader:async material=>{calls.push({open:material.id});},
    attach:async(taskId,material)=>{calls.push({taskId,libraryId:material.id});return {ok:true,state:{tasks:[]}};}
  });
  return {invoke:(event,method,options={})=>handlers.get('study:material')(event,method,options),calls};
}

test('导入只读原生选窗确认的文件，资料路径留在主进程',async()=>{
  const h=setup();
  const result=await h.invoke(valid,'import',{filename:'forged'});
  assert.equal(result.ok,true);
  assert.equal(result.data.name,entry.name);
  assert.equal(Object.hasOwn(result.data,'previewPath'),false);
  assert.equal(h.calls[0].win,panel);
  assert.deepEqual(h.calls[0].options.filters[0].extensions.sort(),['doc','docx','markdown','md','pdf','ppt','pptx']);
  assert.equal(h.calls[1],'C:\\sensitive\\sample.pdf');
  assert.equal(Object.hasOwn((await h.invoke(valid,'list')).data[0],'previewPath'),false);
  assert.equal(Object.hasOwn((await h.invoke(valid,'info',{id:entry.id})).data,'previewPath'),false);
  assert.equal((await setup([]).invoke(valid,'import')).data,null);
});

test('资料接口只允许面板主 frame，挂接和打开只接受已登记编号',async()=>{
  const h=setup();
  for(const operation of ['list','import','open','attach']){
    assert.equal((await h.invoke({sender,senderFrame:{}},operation,{id:entry.id})).ok,false);
  }
  assert.equal(h.calls.length,0);
  assert.equal((await h.invoke(valid,'open',{id:'../file'})).ok,false);
  assert.equal(h.calls.length,0);
  assert.equal((await h.invoke(valid,'open',{id:entry.id})).data,true);
  const attached=await h.invoke(valid,'attach',{id:entry.id,taskId:'task-1'});
  assert.equal(attached.ok,true);
  assert.deepEqual(h.calls.at(-1),{taskId:'task-1',libraryId:entry.id});
});

test('阅读窗口只请求当前文档和当前格式需要的本地资源',()=>{
  const pdf='study-reader://local/document';
  const shell='study-reader://local/app/material-reader.html';
  assert.equal(allowReaderRequest(pdf+'#page=2',{pdf:true}),true);
  assert.equal(allowReaderRequest('study-reader://local/pdfjs/pdf.worker.mjs',{pdf:true}),true);
  assert.equal(allowReaderRequest('study-reader://local/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap',{pdf:true}),true);
  assert.equal(allowReaderRequest('study-reader://local/pdfjs/cmaps/%2e%2e/private.bcmap',{pdf:true}),false);
  assert.equal(allowReaderRequest('file:///library/another.pdf',{pdf:true}),false);
  assert.equal(allowReaderRequest('https://invalid.example/hidden.png',{pdf:true}),false);
  assert.equal(allowReaderRequest(shell,{pdf:false}),true);
  assert.equal(allowReaderRequest(pdf,{pdf:false}),false);
  assert.equal(allowReaderRequest('study-reader://different/app/material-reader.html',{pdf:false}),false);
});

test('Markdown 生成可读结构，文内 HTML 和远程链接不会执行',()=>{
  const markup=renderMarkdown('# 课程\\n\\n**重点** 和 \`术语\`\\n\\n- 甲\\n- 乙\\n\\n> 我自己的问题\\n\\n| A | B |\\n|---|---|\\n| 1 | 2 |\\n\\n\`\`\`html\\n<script>alert(1)</script>\\n\`\`\`\\n\\n[课堂资料](https://invalid.example)\\n<img src=x onerror=alert(2)>'.replaceAll('\\n','\n'));
  assert.match(markup,/<h1>课程<\/h1>/);
  assert.match(markup,/<strong>重点<\/strong>/);
  assert.match(markup,/<code>术语<\/code>/);
  assert.match(markup,/<ul><li>甲<\/li><li>乙<\/li><\/ul>/);
  assert.match(markup,/<blockquote>/);
  assert.match(markup,/<table>/);
  assert.match(markup,/&lt;script&gt;/);
  assert.match(markup,/课堂资料/);
  assert.doesNotMatch(markup,/<script|<img|<[^>]+\s(?:href|src)=/);
});
