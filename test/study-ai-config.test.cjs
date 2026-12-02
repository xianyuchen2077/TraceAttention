'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readLocalAIConfig, withLocalAISettings} = require('../study/ai-local-config.cjs');

function settings() {
  const state = {mode:'local',model:'deepseek-v4-pro',hasKey:false,sessionOnly:false,encryptionAvailable:true,problem:''};
  const credentials = {mode:'local',model:'deepseek-v4-pro',apiKey:''};
  return {
    init:async()=>state,
    publicState:()=>state,
    credentials:()=>credentials,
    save:async input=>({saved:input})
  };
}

test('空白文件或未找到文件时保留原来的本机设置入口',async()=>{
  const empty = await readLocalAIConfig('test.json',async()=>'\uFEFF{"apiKey":""}');
  const missing = await readLocalAIConfig('test.json',async()=>{throw Object.assign(new Error(),{code:'ENOENT'});});
  const base = settings();
  assert.equal(withLocalAISettings(base,empty),base);
  assert.equal(withLocalAISettings(base,missing),base);
});

test('同一个密钥供文字和视觉使用，公开状态只返回配置状态',async()=>{
  const key = 'fake-integration-key';
  const config = await readLocalAIConfig('test.json',async(filename,encoding)=>{
    assert.equal(filename,'test.json');
    assert.equal(encoding,'utf8');
    return '\uFEFF'+JSON.stringify({apiKey:' '+key+' ',textModel:'deepseek-v4-pro'});
  });
  const base = settings();
  const text = withLocalAISettings(base,config);
  const vision = withLocalAISettings(base,config,{vision:true});
  assert.deepEqual(text.credentials(),{mode:'deepseek',model:'deepseek-v4-pro',apiKey:key});
  assert.deepEqual(vision.credentials(),{mode:'deepseek',model:'deepseek-flash',apiKey:key});
  assert.equal((await vision.init()).fileManaged,true);
  assert.equal(text.publicState().hasKey,true);
  assert.equal(JSON.stringify(text.publicState()).includes(key),false);
  await assert.rejects(text.save({mode:'local'}),{code:'AI_SETTINGS'});
  assert.equal(base.publicState().mode,'local');
});

test('无效文件暂停两条请求路径，并且提示不会包含文件里的内容',async()=>{
  const secret = 'fake-key-kept-out-of-status';
  const invalidBodies = [
    '{"apiKey":"'+secret,
    JSON.stringify({apiKey:'first\r\nsecond'}),
    JSON.stringify({apiKey:secret,textModel:'unknown-model'}),
    JSON.stringify({apiKey:42})
  ];
  for(const contents of invalidBodies){
    const config = await readLocalAIConfig('test.json',async()=>contents);
    const state = withLocalAISettings(settings(),config,{vision:true});
    assert.equal(state.publicState().fileManaged,true);
    assert.equal(state.publicState().hasKey,false);
    assert.match(state.publicState().problem,/study-api\.local\.json/);
    assert.equal(state.publicState().problem.includes(secret),false);
    assert.equal(state.credentials().mode,'local');
    assert.equal(state.credentials().apiKey,'');
  }
});

test('只填密钥时两个接口共用默认模型',async()=>{
  const config = await readLocalAIConfig('test.json',async()=>'{"apiKey":"fake-key"}');
  assert.equal(withLocalAISettings(settings(),config).credentials().model,'deepseek-flash');
});
