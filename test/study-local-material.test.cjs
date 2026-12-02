const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {randomUUID} = require('node:crypto');
const base = path.join(__dirname,'../frontend/pages/study-panel');
const markdown = require(path.join(base,'sections/local-material/markdown.js'));

class Store {
  getItem(key) { return this[key] ?? null; }
  setItem(key, value) { this[key] = value; }
  removeItem(key) { delete this[key]; }
}

function openPanel(storage) {
  const elements = new Map();
  const plans = [];
  const document = {
    createElement: () => ({}),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, {
        value:'', children:[],
        replaceChildren() {this.children = []; this.value = ''; this.innerHTML = '';},
        appendChild(el) {this.children.push(el);},
        add(option) {this.children.push(option); this.value ||= option.value;},
        showModal() {this.open = true;}, close() {this.open = false;},
        querySelectorAll(selector) {
          if (selector === 'p') return this.children;
          return [...(this.innerHTML || '').matchAll(/<h[1-6]>([^<]+)<\/h[1-6]>/g)].map(m => ({textContent:m[1]}));
        }
      });
      return elements.get(id);
    }
  };
  const context = {document, localStorage:storage, TextDecoder, crypto:{randomUUID},
    Option:class {constructor(text,value){Object.assign(this,{text,value});}},
    window:{TraceAttentionMarkdown:markdown, confirm:() => false},
    startPlan:plan => {plans.push(JSON.parse(JSON.stringify(plan))); return true;}};
  vm.runInNewContext(fs.readFileSync(path.join(base,'sections/local-material/library.js'),'utf8')+
    '\nStudyMaterialLibrary.setup(startPlan);', context);
  const get = id => document.getElementById(id);
  get('open-library').onclick();
  async function importFile(name, source) {
    const bytes = new TextEncoder().encode(source);
    get('library-file').files = [{name,size:bytes.byteLength,arrayBuffer:async()=>bytes.buffer}];
    await get('library-file').onchange();
  }
  return {get, plans, importFile};
}

test('学习面板资料入口导入、重开、切换、阅读及按章节拆解', async () => {
  const html = fs.readFileSync(path.join(base,'panel.html'),'utf8');
  assert.match(html,/id="open-library"/);
  for (const [,asset] of html.matchAll(/(?:src|href)="([^"?]+)/g)) assert.ok(fs.existsSync(path.join(base,asset)),asset);
  const store = new Store();
  const first = openPanel(store);
  await first.importFile('课件.md','# 图像\n## 颜色\n说明');
  const key = first.get('library-select').value;
  await first.importFile('补充.txt','先看定义\n再读例题');
  const reopened = openPanel(store);
  assert.equal(reopened.get('library-select').children.length,2);
  reopened.get('library-select').value = key;
  reopened.get('library-select').onchange();
  assert.match(reopened.get('library-reader').innerHTML,/<h2>颜色<\/h2>/);
  await reopened.get('library-plan').onclick();
  assert.equal(reopened.get('material-library').open,false);
  assert.match(reopened.plans[0].firstStep,/图像/);
  assert.match(reopened.plans[0].suggestions[0],/颜色/);
  reopened.get('library-remove').onclick();
  assert.ok(store.getItem(key),'取消删除保留资料');
});

test('配额不足或文件无效时保留已有资料、选中状态和阅读正文',async () => {
  const store = new Store();
  const panel = openPanel(store);
  await panel.importFile('原文.txt','第一节');
  const key = panel.get('library-select').value;
  const before = store.getItem(key);
  Object.defineProperty(store,'setItem',{value() {throw new DOMException('full','QuotaExceededError');}});
  await panel.importFile('新文.txt','第二节');
  assert.match(panel.get('library-status').textContent,/空间不足/);
  await panel.importFile('空文.txt','  ');
  assert.match(panel.get('library-status').textContent,/没有可阅读/);
  assert.equal(store.getItem(key),before);
  assert.equal(panel.get('library-select').value,key);
  assert.equal(panel.get('library-reader').children[0].textContent,'第一节');
  assert.equal(Object.keys(store).length,1);
});
