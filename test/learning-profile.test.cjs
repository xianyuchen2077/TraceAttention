const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {learningProfile} = require('../backend/services/system/tables/learning-profile.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'learning-profile-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  function profile(name,data) {
    const dir = path.join(root,name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir,'yuns-desktop-pet-config.json'),JSON.stringify(data));
    return dir;
  }
  return {root,profile};
}

test('use the original profile and lock when a previous learning session exists', t=>{
  const {root,profile}=fixture(t);
  const config={studyDemo:{v1:{schemaVersion:1,tasks:[],rounds:[]}}};
  profile('unrelated',config);
  profile('Example-OS-Demo',{studyDemo:{other:true}});
  const previous=profile('Earlier-OS-Demo',config);
  assert.equal(learningProfile(root),previous);
  assert.equal(fs.existsSync(path.join(root,'TraceAttention-Learning')),false);
});

test('recognize a materials-only profile; explicit current directory takes precedence', t=>{
  const {root,profile}=fixture(t);
  const current=path.join(root,'TraceAttention-Learning');
  assert.equal(learningProfile(root),current);
  const defaults={themeColor:'shiba',apiConfigs:[],mcpServers:[],alwaysOnTop:false};
  const previous=profile('Earlier-OS-Demo',defaults);
  assert.equal(learningProfile(root),previous);
  profile('Copy-OS-Demo',defaults);
  assert.throws(()=>learningProfile(root),/多个学习资料目录/);
  profile('TraceAttention-Learning',{studyDemo:{v1:{schemaVersion:1,tasks:[],rounds:[]}}});
  assert.equal(learningProfile(root),current);
});

test('damaged configuration cannot silently discard an existing profile or print its contents', t=>{
  const {root,profile}=fixture(t);
  const previous=profile('Earlier-OS-Demo',{});
  fs.writeFileSync(path.join(previous,'yuns-desktop-pet-config.json'),'private broken document');
  assert.throws(()=>learningProfile(root),error=>error.message.includes('旧学习配置')&&!error.message.includes('private'));
});

test('initial Chromium files leave a historical learning profile available', t=>{
  const {root,profile}=fixture(t);
  const previous=profile('Earlier-OS-Demo',{studyDemo:{v1:{schemaVersion:1,tasks:[],rounds:[]}}});
  const current=path.join(root,'TraceAttention-Learning');
  fs.mkdirSync(current);
  assert.equal(learningProfile(root),previous);
  fs.writeFileSync(path.join(current,'Preferences'),'{}');
  const db=path.join(current,'Local Storage','leveldb');
  fs.mkdirSync(db,{recursive:true});
  for (const name of ['CURRENT','MANIFEST-000001','LOG']) fs.writeFileSync(path.join(db,name),'metadata');
  fs.writeFileSync(path.join(db,'000003.log'),'');
  assert.equal(learningProfile(root),previous);
  fs.writeFileSync(path.join(db,'000003.log'),'persisted');
  assert.equal(learningProfile(root),current);
});

test('current AI settings alone keep the current profile selected', t=>{
  const {root,profile}=fixture(t);
  profile('Earlier-OS-Demo',{themeColor:'shiba',apiConfigs:[],mcpServers:[],alwaysOnTop:false});
  const current=path.join(root,'TraceAttention-Learning');
  fs.mkdirSync(current);
  fs.writeFileSync(path.join(current,'study-ai.json'),'{}');
  assert.equal(learningProfile(root),current);
});
