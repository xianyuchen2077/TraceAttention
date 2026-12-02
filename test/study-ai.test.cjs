const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs');
const vm=require('node:vm');
const {normalizeInput,validateResult,buildMessages}=require('../study/ai-contract.cjs');
const {createAISettings}=require('../study/ai-settings.cjs');
const {createAIService}=require('../study/ai-service.cjs');

const plan={goal:'解释 TCP 三次握手的目的',why:'先建立连接过程的心智模型',successCheck:'不看图，说明每次握手确认了什么',steps:[{action:'画出客户端和服务器两列',check:'能标出双方初始状态'},{action:'标出 SYN 与 ACK',check:'说明对应的确认关系'}]};
const review={summary:'我能画出三次消息，但解释第三次的作用还不流畅',uncertainty:'第三次握手的作用',nextStep:'用丢失第三次消息的情形解释',question:'服务器收到第二次消息就能确认双方都准备好了吗？',adjustment:'先口头解释，再对照教材修正'};
const secure={isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from('cipher:'+s),decryptString:b=>b.toString().slice(7)};
async function settings(initial=null){let disk=initial;const s=createAISettings({read:async()=>disk,write:async value=>{disk=value;},secure});await s.init();return {s,disk:()=>disk};}
async function configured(){const {s}=await settings();await s.save({mode:'deepseek',model:'deepseek-flash',apiKey:'test-key-not-real',remember:true});return s;}
async function server(t,handler){const srv=http.createServer(handler);await new Promise(r=>srv.listen(0,'127.0.0.1',r));t.after(()=>{srv.closeAllConnections?.();srv.close();});return `http://127.0.0.1:${srv.address().port}/chat/completions`;}
function answer(res,value,finish='stop'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{finish_reason:finish,message:{content:typeof value==='string'?value:JSON.stringify(value)}}],usage:{prompt_tokens:200,completion_tokens:100}}));}
const rendererSource=fs.readFileSync(require.resolve('../renderer/study/ai-assist.js'),'utf8');
async function renderer(api,onNotice=()=>{}){
 const window={};
 vm.runInNewContext(rendererSource,{window,document:{querySelector:()=>null},crypto:require('node:crypto')});
 const component=window.StudyPetAI.create({api,onChange:()=>{},onNotice});
 await component.init();return component;
}

test('只发送白名单文本，支持其他学科，提示词要求自主解释和可检验的小步',()=>{
 const input=normalizeInput({kind:'plan',context:{intent:'学习 TCP 三次握手',priorKnowledge:'知道客户端/服务端',difficulty:'背不住过程',screenshots:['secret'],apiKey:'secret'}});
 assert.equal(input.context.intent,'学习 TCP 三次握手');assert.equal(input.context.apiKey,undefined);assert.equal(input.context.screenshots,undefined);
 const messages=buildMessages(input);assert.match(messages[0].content,/JSON/i);assert.match(messages[0].content,/用户/);assert.match(messages[0].content,/掌握/);assert.ok(!JSON.stringify(messages).includes('secret'));
 assert.throws(()=>normalizeInput({kind:'chat',context:{}}));assert.throws(()=>normalizeInput({kind:'plan',context:{intent:'x'.repeat(5001)}}));
});
test('模型结果校验完整结构和长度，空、截断、错误步骤不能当成计划',()=>{
 assert.equal(validateResult('plan',plan).steps.length,2);
 assert.throws(()=>validateResult('plan',{goal:'x',steps:[]}));assert.throws(()=>validateResult('plan',{...plan,steps:[{action:'',check:''}]}));
 assert.throws(()=>validateResult('review',{summary:42}));assert.equal(validateResult('review',review).question,review.question);
});
test('密钥只在主进程取得，持久层加密，公有设置不回显密钥',async()=>{
 const {s,disk}=await settings();assert.equal(s.publicState().mode,'local');
 await s.save({mode:'deepseek',model:'deepseek-flash',apiKey:'test-key-not-real',remember:true});
 assert.equal(s.credentials().apiKey,'test-key-not-real');assert.equal(s.publicState().hasKey,true);assert.ok(!JSON.stringify(s.publicState()).includes('test-key'));
 assert.ok(!JSON.stringify(disk()).includes('test-key'));const reopened=(await settings(disk())).s;assert.equal(reopened.credentials().apiKey,'test-key-not-real');
 await s.save({mode:'local',model:'deepseek-flash',apiKey:'',remember:true});assert.equal(s.publicState().hasKey,true);
 await s.save({mode:'local',model:'deepseek-flash',forgetKey:true,remember:true});assert.equal(s.publicState().hasKey,false);
});
test('设置保存失败回滚，加密不可用时可仅本次会话使用',async()=>{
 let fail=false;const s=createAISettings({read:async()=>null,write:async()=>{if(fail)throw Error('disk');},secure});await s.init();
 await s.save({mode:'deepseek',model:'deepseek-flash',apiKey:'old-key',remember:true});fail=true;
 await assert.rejects(()=>s.save({mode:'deepseek',model:'deepseek-v4-pro',apiKey:'new-key',remember:true}));assert.equal(s.credentials().apiKey,'old-key');assert.equal(s.publicState().model,'deepseek-flash');
 const session=createAISettings({read:async()=>null,write:async()=>{},secure:{isEncryptionAvailable:()=>false}});await session.init();
 await assert.rejects(()=>session.save({mode:'deepseek',model:'deepseek-flash',apiKey:'session-key',remember:true}));
 await session.save({mode:'deepseek',model:'deepseek-flash',apiKey:'session-key',remember:false});assert.equal(session.publicState().sessionOnly,true);
});
test('本地模式/无密钥/未确认发送不触网',async()=>{
 const {s}=await settings();let calls=0;const service=createAIService({settings:s,transport:()=>{calls++;}});
 assert.equal((await service.request({requestId:'local-1',kind:'plan',context:{intent:'TCP'},consent:true})).code,'AI_DISABLED');
 await s.save({mode:'deepseek',model:'deepseek-flash',remember:true});assert.equal((await service.request({requestId:'local-2',kind:'plan',context:{intent:'TCP'},consent:true})).code,'AI_KEY_MISSING');
 await s.save({mode:'deepseek',model:'deepseek-flash',apiKey:'fake',remember:true});
 for(const consent of [undefined,false,'true',1,{}]){
  assert.equal((await service.request({requestId:'local-3',kind:'plan',context:{intent:'TCP'},consent})).code,'AI_CONSENT_REQUIRED');
 }
 assert.equal(calls,0);
});
test('由启动文件配置时，设置不显示密钥表单并提示修复无效文件',async()=>{
 let saves=0;
 const api={getAISettings:async()=>({ok:true,settings:{mode:'deepseek',model:'deepseek-v4-pro',hasKey:true,fileManaged:true}}),requestAI:async()=>{},saveAISettings:async()=>{saves++;}};
 const managed=await renderer(api);
 assert.equal(managed.ready(),true);
 assert.match(managed.settingsView(),/study-api\.local\.json/);
 assert.match(managed.settingsView(),/deepseek-v4-pro/);
 assert.doesNotMatch(managed.settingsView(),/data-ai-field|ai-save-settings|ai-forget-key/);
 await managed.handle('ai-save-settings');
 assert.equal(saves,0);
 const broken=await renderer({...api,getAISettings:async()=>({ok:true,settings:{mode:'local',hasKey:false,fileManaged:true,problem:'请修好配置文件并重启'}})});
 assert.equal(broken.ready(),false);
 assert.match(broken.settingsView(),/请修好配置文件并重启/);
 assert.doesNotMatch(broken.settingsView(),/data-ai-field/);
 const legacy=await renderer({...api,getAISettings:async()=>({ok:true,settings:{mode:'local',hasKey:false}})});
 assert.match(legacy.settingsView(),/type="password"/);
});
test('发送计划与采用候选分开，取消任一步都保留原草稿',async()=>{
 const requests=[],applied=[];
 const response={ok:true,requestId:'test-request',result:plan};
 const component=await renderer({
  getAISettings:async()=>({ok:true,settings:{mode:'deepseek',hasKey:true}}),
  requestAI:async input=>{requests.push(input);return response;}
 });
 const open=()=>component.open({
  kind:'plan',context:{intent:'想学 TCP',variant:'smaller'},valid:()=>true,
  apply:async result=>{applied.push(result);}
 });
 open();
 assert.match(component.previewView(),/把当前首步再拆小/);
 assert.equal(requests.length,0);
 await component.handle('ai-preview-cancel');
 assert.equal(requests.length,0);
 open();await component.handle('ai-send');
 assert.equal(requests.length,1);
 assert.equal(requests[0].consent,true);
 assert.equal(applied.length,0);
 assert.match(component.previewView(),/使用这个候选/);
 assert.match(component.previewView(),/画出客户端和服务器两列/);
 await component.handle('ai-preview-cancel');
 assert.equal(applied.length,0);
 open();await component.handle('ai-send');
 await component.handle('ai-use-plan');
 assert.deepEqual(applied,[response]);
});
test('点击确认前已经过期的预览不发送',async()=>{
 let requests=0,valid=true;
 const component=await renderer({
  getAISettings:async()=>({ok:true,settings:{mode:'deepseek',hasKey:true}}),
  requestAI:async()=>{requests++;}
 });
 component.open({kind:'review',context:{phase:'stage'},valid:()=>valid});
 valid=false;
 await component.handle('ai-send');
 assert.equal(requests,0);
 assert.equal(component.hasPreview(),false);
});
test('阶段自检和结束复盘各自确认，过程线索默认留在本机',async()=>{
 const requests=[],applied=[];
 const component=await renderer({
  getAISettings:async()=>({ok:true,settings:{mode:'deepseek',hasKey:true}}),
  requestAI:async input=>{requests.push(input);return {ok:true,result:review};}
 });
 const evidence=[{id:'one',observation:'已选线索'},{id:'two',observation:'另一条线索'}];
 for(const [phase,label] of [['stage','学习中途'],['end','结束复盘']]){
  component.open({kind:'review',taskId:'task',reflectionId:'draft',context:{phase,selfReport:'我能画出握手过程'},evidence,valid:()=>true,apply:async response=>{applied.push(response.result);}});
  assert.match(component.previewView(),new RegExp(label));
  assert.equal(requests.length,phase==='stage'?0:1);
  if(phase==='end')component.input({dataset:{aiEvidence:'one'},checked:true});
  await component.handle('ai-send');
 }
 assert.deepEqual(requests.map(r=>r.context.phase),['stage','end']);
 assert.equal(requests[0].context.evidence.length,0);
 assert.equal(requests[1].context.evidence.length,1);
 assert.equal(requests[1].context.evidence[0].id,'one');
 assert.equal(requests[1].context.selfReport,'我能画出握手过程');
 assert.equal(applied.length,2);
});
test('真实 HTTP 模拟：DeepSeek JSON 协议、关闭思考、限额、返回来源，不泄露 Key',async t=>{
 let seen;const endpoint=await server(t,(req,res)=>{let body='';req.on('data',x=>body+=x);req.on('end',()=>{seen={headers:req.headers,body:JSON.parse(body)};answer(res,plan);});});
 const service=createAIService({settings:await configured(),endpoint,allowLoopbackForTests:true});
 const result=await service.request({requestId:'http-plan',kind:'plan',context:{intent:'学习 TCP'},consent:true});
 assert.equal(result.ok,true);assert.equal(result.result.goal,plan.goal);assert.equal(seen.headers.authorization,'Bearer test-key-not-real');assert.equal(seen.body.response_format.type,'json_object');assert.equal(seen.body.thinking.type,'disabled');assert.ok(seen.body.max_tokens<=2000);assert.equal(seen.body.stream,false);assert.equal(result.source.model,'deepseek-flash');assert.ok(!JSON.stringify(result).includes('test-key'));
});
test('没有自己的理解时，模型只能给自检问题/策略，不能代写收获',async t=>{
 const endpoint=await server(t,(_req,res)=>answer(res,review));const service=createAIService({settings:await configured(),endpoint,allowLoopbackForTests:true});
 const result=await service.request({requestId:'empty-review',kind:'review',context:{phase:'stage',goal:'TCP',selfReport:'',uncertainty:'',nextIntent:'',evidence:[]},consent:true});
 assert.equal(result.ok,true);assert.equal(result.result.summary,'');assert.equal(result.result.uncertainty,'');assert.equal(result.result.question,review.question);
});
test('错误响应、空 JSON、非 JSON、截断、超时均保留草稿路径且不自动重试',async t=>{
 let calls=0;const endpoint=await server(t,(req,res)=>{calls++;if(calls===1){res.statusCode=401;res.end('test-key-not-real private server text');}else if(calls===2)answer(res,'   ');else if(calls===3)answer(res,'<html>bad</html>');else if(calls===4)answer(res,plan,'length');else if(calls===5){res.statusCode=429;res.end('busy');}else setTimeout(()=>answer(res,plan),100);});
 const service=createAIService({settings:await configured(),endpoint,allowLoopbackForTests:true,timeoutMs:40});
 for(const [i,code] of ['AI_AUTH','AI_INVALID_RESPONSE','AI_INVALID_RESPONSE','AI_TRUNCATED','AI_RATE_LIMIT','AI_TIMEOUT'].entries()){
  const result=await service.request({requestId:`bad-${i}`,kind:'plan',context:{intent:'TCP'},consent:true});assert.equal(result.code,code);assert.ok(!JSON.stringify(result).includes('test-key'));assert.equal(result.ok,false);
 }
 assert.equal(calls,6);
});
test('取消在途请求，重复/并发调用拒绝，重定向不携带 Key 跟随',async t=>{
 let calls=0;const endpoint=await server(t,(_req,res)=>{calls++;setTimeout(()=>answer(res,plan),200);});
 const service=createAIService({settings:await configured(),endpoint,allowLoopbackForTests:true});
 const first=service.request({requestId:'cancel-me',kind:'plan',context:{intent:'TCP'},consent:true});await new Promise(r=>setTimeout(r,15));
 assert.equal((await service.request({requestId:'second',kind:'plan',context:{intent:'TCP'},consent:true})).code,'AI_BUSY');service.cancel('cancel-me');assert.equal((await first).code,'AI_CANCELLED');
 const redirect=await server(t,(_req,res)=>{res.writeHead(302,{Location:'https://example.com/'});res.end();});const s2=createAIService({settings:await configured(),endpoint:redirect,allowLoopbackForTests:true});assert.equal((await s2.request({requestId:'redirect',kind:'plan',context:{intent:'TCP'},consent:true})).code,'AI_HTTP');assert.equal(calls,1);
 assert.throws(()=>createAIService({settings:{},endpoint:'https://example.com'}));
});
