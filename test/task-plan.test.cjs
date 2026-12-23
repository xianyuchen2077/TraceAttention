'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createApiConfig}=require('../backend/services/system/api/api-config.cjs');
const {createScreenVision}=require('../backend/services/focus/api/screen-vision.cjs');
const {parsePlan}=require('../backend/services/focus/api/task-plan.cjs');
const {start}=require('../frontend/pages/attention/session.js');
const config={endpoint:'https://fixture.invalid/v1',protocol:'openai',model:'mock',key:'fake-test-token'};
const plan={mode:'explore',goal:'比较两个方案',step:'列出需求',queue:['画出原型','比较成本'],success:'说明取舍'};
const input={description:'我想比较两个方案'};
const answer=content=>({statusCode:200,data:{choices:[{message:{content}}]}});
test('计划只接收有效字段，拒绝格式错误、重复步骤、越界或密钥回显',()=>{
  assert.equal(parsePlan('bad',config.key),null);
  for(const patch of [{mode:'automatic'},{goal:''},{step:400},{success:'   '},{goal:'a'.repeat(161)},
    {step:'第一步\n其他'},{queue:'foo'},{queue:[plan.step]},{queue:[config.key]},
    {queue:Array.from({length:8},(_,i)=>String(i))}]){
    assert.equal(parsePlan(JSON.stringify({...plan,...patch}),config.key),null);
  }
  const draft=parsePlan('```json\n'+JSON.stringify({...plan,detection:true})+'\n```',config.key);
  assert.deepEqual(draft,plan);
  assert.deepEqual(start({...draft,items:[]}).queue,plan.queue);
});
test('两种协议均只把描述作为用户内容，计划不读取学习记忆、不触发截图',async()=>{
  for(const protocol of ['openai','anthropic']){
    let sent;
    const api=createScreenVision({}, {request:async payload=>{
      sent=payload;
      const text=JSON.stringify(plan);
      return protocol==='openai'?answer(text):{statusCode:200,data:{content:[{type:'text',text}]}};
    }});
    assert.equal((await api.plan(input)).status,'unconfigured');
    assert.equal(api.configure({...config,protocol}).status,'ok');
    assert.deepEqual(await api.plan({...input,ignored:'not sent'}),{status:'ok',draft:plan});
    const message=sent.body.messages.at(-1);
    assert.equal(message.role,'user');
    assert.deepEqual(JSON.parse(message.content),input);
    assert.match(sent.body.system || sent.body.messages[0].content,/"queue"/);
    assert(!JSON.stringify(sent.body).includes(config.key));
    assert.equal(api.status().active,false);
    assert.equal(api.status().verification,undefined);
  }
});
test('描述含密钥不发送，阻止重复请求，配置变更使旧结果失效，服务失败可以重试',async()=>{
  let reply,calls=0;
  const api=createScreenVision({}, {request:async()=>{calls++;return reply;}});
  api.configure(config);
  for(const description of ['',config.key,'a'.repeat(2001)])assert.equal((await api.plan({description})).status,'invalid_input');
  assert.equal(calls,0);
  reply=new Promise(()=>{});
  const task=api.plan(input);
  assert.equal((await api.plan(input)).status,'busy');
  api.configure({...config,model:'second'});
  assert.equal((await task).status,'config_changed');
  for(const [value,status] of [[{statusCode:401},'auth_error'],[answer('invalid'),'invalid_response'],[answer(JSON.stringify(plan)),'ok']]){
    reply=value;assert.equal((await api.plan(input)).status,status);
  }
});
test('加密数据与服务地址一起保存和清除，无法加密时不写明文、不误覆盖旧配置',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ta-api-'));
  t.after(()=>{assert.equal(path.dirname(dir),path.resolve(os.tmpdir()));fs.rmSync(dir,{recursive:true,force:true});});
  let value;
  const safe={isEncryptionAvailable:()=>true,encryptString:s=>{value=s;return Buffer.from('ciphertext');},
    decryptString:b=>{assert.equal(b.toString(),'ciphertext');return value;}};
  const store=createApiConfig(dir,safe,'win32');
  const fallback=createApiConfig(dir,undefined);
  const insecure=createApiConfig(dir,{...safe,getSelectedStorageBackend:()=>'basic_text'},'linux');
  for(const temp of [fallback,insecure]){
    assert(temp.save(config));assert.equal(temp.state(),'session');assert.deepEqual(fs.readdirSync(dir),[]);
  }
  const api=createScreenVision({});
  assert.equal(api.configure(config,store.save).status,'ok');
  assert.equal(api.configure({...config,model:'changed',key:undefined},store.save).status,'ok');
  assert.equal(JSON.parse(value).key,config.key);
  assert.equal(api.configure({endpoint:'https://other.invalid'},store.save).status,'invalid_config');
  assert.equal(api.configure({...config,model:'wrong'},fallback.save).status,'storage_error');
  assert.equal(api.status().model,'changed');
  const fresh=createScreenVision({});
  store.restore(fresh.configure);
  assert.equal(fresh.status().model,'changed');
  assert(!JSON.stringify(fresh.status()).includes(config.key));
  const broken=createApiConfig(dir,{...safe,decryptString(){throw Error('locked');}},'win32');
  broken.restore(fresh.configure);
  assert.equal(broken.state(),'unreadable');
  assert(broken.clear());assert.deepEqual(fs.readdirSync(dir),[]);
});
