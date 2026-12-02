const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {createStudyEngine} = require('../study/engine.cjs');
const {emptyState} = require('../study/fixtures.cjs');

const pdf = {id:'pdf-1',name:'课件 <一>.pdf',format:'pdf',kind:'pdf'};
const course = {...pdf,id:'3a2a0430-27d5-4c82-8e0d-c42cd0578b2f'};
const note = {id:'note-1',name:'我的笔记.md',format:'md',kind:'markdown'};
const task = {id:'task-1',title:'我的任务 <一>',status:'ready',material:{}};
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
})[ch]);
const button = (label,action,{attrs=''}={}) => `<button data-action="${action}" ${attrs}>${escape(label)}</button>`;
const rendererPath = path.join(__dirname,'../renderer/study');

function setup(handler) {
  const window = {};
  const notices = [];
  const calls = [];
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../renderer/study/material-library.js'),'utf8'),{window});
  const library = window.StudyPetMaterialLibrary.create({
    api:{material:async (operation,payload)=>{
      calls.push({operation,...payload});
      return handler(operation,payload);
    }},
    button,escape,onChange:()=>{},onNotice:message=>notices.push(message)
  });
  return {library,calls,notices};
}

test('没有任务也能查看资料库并用资料 ID 打开文件', async () => {
  const {library,calls} = setup(operation=>({ok:true,data:operation==='list'?[pdf,note]:true}));
  assert.match(library.view(),/正在读取资料库/);
  await library.load();
  const view=library.view();
  assert.match(view,/课件 &lt;一&gt;\.pdf/);
  assert.match(view,/我的笔记\.md/);
  assert.match(view,/打开资料/);
  assert.doesNotMatch(view,/material-attach/);
  await library.open(pdf.id);
  assert.deepEqual(calls,[{operation:'list'},{operation:'open',id:pdf.id}]);
});

test('取消导入会保留资料列表，成功导入会加入本机资料库', async () => {
  let nextImport=null;
  const {library,notices} = setup(operation=>({ok:true,data:operation==='list'?[pdf]:nextImport}));
  await library.load();
  assert.equal(await library.importFile(),null);
  assert.match(library.view(),/课件/);
  assert.deepEqual(notices,[]);
  nextImport=note;
  assert.equal(await library.importFile(),note);
  assert.match(library.view(),/我的笔记/);
  assert.match(notices.at(-1),/已导入/);
});

test('只对可修改的普通任务显示关联操作，已关联的文件可直接打开', async () => {
  const updated={activeTaskId:task.id,tasks:[{...task,material:{libraryId:pdf.id}}]};
  const {library,calls} = setup(operation=>({ok:true,data:operation==='list'?[pdf,note]:{state:updated}}));
  await library.load();
  assert.match(library.view(task),/用于当前任务/);
  assert.match(library.view(task),/我的任务 &lt;一&gt;/);
  assert.doesNotMatch(library.view({...task,caseId:'hci'}),/material-attach/);
  assert.doesNotMatch(library.view({...task,status:'completed'}),/material-attach/);
  assert.equal(await library.attach(task,pdf.id),updated);
  assert.deepEqual(calls.at(-1),{operation:'attach',taskId:task.id,id:pdf.id});
  assert.match(library.view(updated.tasks[0]),/当前任务使用中/);
  assert.match(library.openButton(pdf.id),/data-id="pdf-1"/);
});

test('读取失败时允许重试，预览失败时可显示后端提供的处理方法', async () => {
  let available=false;
  const {library,notices} = setup(operation=>{
    if(operation==='list')return available?{ok:true,data:[]}:{ok:false,error:'资料列表暂时无法读取。'};
    return {ok:false,error:'请先安装相应的 Office 应用，或转换成 PDF。'};
  });
  await library.load();
  assert.match(library.view(),/资料列表暂时无法读取/);
  assert.match(library.view(),/重新读取/);
  available=true;
  await library.load();
  assert.match(library.view(),/还没有导入资料/);
  assert.doesNotMatch(library.view(),/重新读取/);
  assert.equal(await library.open(pdf.id),false);
  assert.match(notices.at(-1),/转换成 PDF/);
});

async function openPanel(engine) {
  const listeners=new Map(),nodes=new Map(),materialCalls=[],requests=[],actions=[];
  const node=()=>({innerHTML:'',scrollTop:0,querySelector(selector){return selector==='.material-shell'&&this.innerHTML.includes('class="material-shell"')?this:null;},addEventListener(){},focus(){},contains:()=>false});
  const document={querySelector:selector=>{
    if(selector==='#ai-key')return null;
    if(!nodes.has(selector))nodes.set(selector,node());
    return nodes.get(selector);
  },querySelectorAll:()=>[],getElementById:()=>null,addEventListener:(event,handler)=>listeners.set(event,handler)};
  const plan={goal:'理解握手顺序',why:'从流程图开始',successCheck:'能口述三次握手',steps:[
    {action:'在图中找出第一次握手',check:'能指出 SYN'},{action:'画出响应箭头',check:'能标出 ACK'}
  ]};
  const window={
    addEventListener(){},
    StudyPetArt:{cat:()=>''},
    StudyPetCases:{create:()=>({banner:()=>'',cancel(){},flush:async()=>true,handle:async()=>false,input:()=>false})},
    StudyPetScreen:{create:()=>({init(){},paintCrop(){},controlsView:()=>''})},
    OSLearningMaterial:{restore(){}},
    studyAPI:{
      getState:async()=>({state:engine.snapshot()}),onState(){},onNavigate(){},onCloseRequested(){},
      dispatch:(action,payload)=>{actions.push({action,payload});return engine.dispatch(action,payload);},
      getAISettings:async()=>({ok:true,settings:{mode:'deepseek',model:'deepseek-v4-pro',hasKey:true}}),
      material:async (operation,payload)=>{
        materialCalls.push({operation,...payload});
        return {ok:true,data:operation==='list'?[course]:course};
      },
      requestAI:async payload=>{
        requests.push(payload);
        return {ok:true,requestId:payload.requestId,result:plan,source:{model:'deepseek-flash'}};
      }
    }
  };
  const context=vm.createContext({window,document,crypto:require('node:crypto'),queueMicrotask,clearTimeout(){},setTimeout:()=>0});
  const settled=()=>new Promise(resolve=>setImmediate(resolve));
  for(const file of ['material-library.js','ai-assist.js','panel.js'])vm.runInContext(fs.readFileSync(path.join(rendererPath,file),'utf8'),context);
  await settled();
  return {
    requests,materialCalls,actions,
    main:()=>nodes.get('#main').innerHTML,
    overlay:()=>nodes.get('#overlay').innerHTML,
    click:async (action,id)=>{
      const target={id:'',dataset:{action,id},hasAttribute:()=>false};
      target.closest=selector=>selector==='[data-action]'?target:null;
      listeners.get('click')({target});
      await settled();
    },
    input:(key,value)=>listeners.get('input')({target:{dataset:{model:'startup',field:key},value}})
  };
}

test('课件拆解在明确同意上传后发送，最终确认时才关联资料并开始学习', async () => {
  const engine=createStudyEngine({getMaterial:async id=>id===course.id?course:null});
  await engine.init();
  await engine.dispatch('onboarding.skip');
  await engine.dispatch('draft.startup',{newDraft:true,intent:'旧意向',materialMode:'os-example'});
  const panel=await openPanel(engine);
  await panel.click('go-materials');
  assert.match(panel.main(),/基于此课件拆解/);
  await panel.click('material-plan',course.id);
  assert.match(panel.main(),/data-view="guide"/);
  assert.match(panel.main(),/课件 &lt;一&gt;\.pdf/);
  assert.doesNotMatch(panel.main(),/use-built-in|suggest-resources|旧意向|混淆资源归属/);
  panel.input('intent','想根据课件弄清握手的顺序');
  await panel.click('ai-plan');
  assert.match(panel.overlay(),/完整文件.*上传到 DeepSeek/);
  assert.match(panel.overlay(),/课件 &lt;一&gt;\.pdf/);
  assert.match(panel.overlay(),/deepseek-flash/);
  assert.match(panel.overlay(),/想根据课件弄清握手的顺序/);
  assert.equal(panel.requests.length,0);
  await panel.click('ai-preview-cancel');
  assert.equal(panel.requests.length,0);
  await panel.click('ai-plan');
  await panel.click('ai-send');
  assert.equal(panel.requests.length,1);
  const [{materialId,draftId,context,consent}]=panel.requests;
  const draft=engine.snapshot().intentDrafts.find(item=>item.id===draftId);
  assert.equal(materialId,course.id);
  assert.equal(draft.materialLibraryId,course.id);
  assert.equal(draft.materialMode,'external');
  assert.equal(consent,true);
  assert.doesNotMatch(JSON.stringify(context),new RegExp(`课件 <一>\\.pdf|${course.id}`));
  assert.equal(engine.snapshot().tasks.length,0);
  await panel.click('ai-use-plan');
  assert.match(panel.main(),/data-view="plan"/);
  assert.match(panel.main(),/课件 &lt;一&gt;\.pdf/);
  assert.doesNotMatch(panel.main(),/全局变量与线程栈/);
  assert.equal(panel.actions.find(item=>item.action==='draft.aiCandidate').payload.expected.materialLibraryId,course.id);
  const candidate=engine.snapshot().intentDrafts.find(item=>item.id===draftId);
  assert.equal(candidate.status,'candidate');
  assert.equal(candidate.materialLibraryId,course.id);
  assert.equal(engine.snapshot().tasks.length,0);
  await panel.click('confirm-plan');
  assert.match(panel.main(),/data-view="study"/);
  assert.match(panel.main(),/已关联的本机资料/);
  assert.match(panel.main(),/打开资料/);
  const state=engine.snapshot();
  assert.equal(state.tasks[0].material.libraryId,course.id);
  assert.equal(state.tasks[0].steps.length,1);
  assert.equal(state.rounds[0].status,'running');
  assert.equal(panel.requests.length,1);
});

test('重开已暂存的课件意向时只读取资料信息，移除后可以保留普通意向', async () => {
  const saved=emptyState();
  saved.onboarding.completedAt='2026-12-02';
  saved.startupDraftId='saved-1';
  saved.intentDrafts.push({id:'saved-1',intent:'我已经写好的意向',status:'intent',materialMode:'external',materialLibraryId:course.id});
  const engine=createStudyEngine({read:async()=>saved});
  await engine.init();
  const panel=await openPanel(engine);
  await panel.click('go-tasks');
  await panel.click('open-draft','saved-1');
  assert.deepEqual(panel.materialCalls,[{operation:'info',id:course.id}]);
  assert.match(panel.main(),/课件 &lt;一&gt;\.pdf/);
  await panel.click('material-plan-remove');
  assert.match(panel.main(),/我已经写好的意向/);
  assert.match(panel.main(),/use-built-in/);
  await panel.click('save-intent');
  assert.equal(panel.actions.findLast(item=>item.action==='draft.startup').payload.materialLibraryId,'');
  assert.equal(engine.snapshot().intentDrafts[0].materialLibraryId||'','');
  assert.equal(panel.requests.length,0);
});
