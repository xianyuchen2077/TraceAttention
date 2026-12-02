'use strict';

const StudyMaterialLibrary = (() => {
  const prefix = 'study.material.v1.';
  function makePlan(name, article) {
    const headings = [...article.querySelectorAll('h1,h2,h3,h4,h5,h6')];
    const sections = headings.length ? headings : [...article.querySelectorAll('p')];
    const excerpts = [...new Set(sections.map(node => node.textContent.trim().slice(0, 84)).filter(Boolean))].slice(0, 12);
    const steps = excerpts.map(section => '读完「' + section + '」，用自己的话记下一条要点');
    if (!steps.length) steps.push('读完第一段，用自己的话记下一条要点');
    return {title: '理解《' + name + '》', firstStep: steps[0], suggestions: steps.slice(1)};
  }
  function setup(startPlan) {
    const byId = id => document.getElementById(id);
    const dialog = byId('material-library');
    const select = byId('library-select');
    const reader = byId('library-reader');
    const message = byId('library-status');
    const fileInput = byId('library-file');
    function read() {
      let item = null;
      if (select.value) item = JSON.parse(localStorage.getItem(select.value));
      reader.replaceChildren();
      if (item?.markdown) reader.innerHTML = window.TraceAttentionMarkdown.renderMarkdown(item.source);
      else if (item) {
        for (const line of item.source.split(/\r?\n/).filter(line => line.trim())) {
          const para = document.createElement('p');
          para.textContent = line;
          reader.appendChild(para);
        }
      }
      byId('library-plan').disabled = !item;
      byId('library-remove').disabled = !item;
      return item;
    }
    function refresh(selected) {
      select.replaceChildren();
      for (const key of Object.keys(localStorage).filter(key => key.startsWith(prefix))) {
        const item = JSON.parse(localStorage.getItem(key));
        select.add(new Option(item.name, key));
      }
      if (selected) select.value = selected;
      read();
    }
    byId('open-library').onclick = () => {
      dialog.showModal();
      message.textContent = '';
      try { refresh(); } catch { message.textContent = '本机资料库无法读取。'; }
    };
    byId('close-library').onclick = () => dialog.close();
    select.onchange = read;
    fileInput.onchange = async () => {
      const file = fileInput.files[0];
      fileInput.value = '';
      if (!file) return;
      try {
        if (!/\.(md|markdown|txt)$/i.test(file.name) || file.size > 128 * 1024) throw Error('请选择 128 KB 以内的 Markdown 或 TXT 文件。');
        const source = new TextDecoder('utf-8', {fatal:true}).decode(await file.arrayBuffer());
        if (!source.trim()) throw Error('文件没有可阅读的文字。');
        const key = prefix + crypto.randomUUID();
        localStorage.setItem(key, JSON.stringify({name:file.name, source, markdown:!(/\.txt$/i.test(file.name))}));
        refresh(key);
        message.textContent = '已保存到本机资料库。';
      } catch (error) {
        message.textContent = error.name === 'QuotaExceededError' ? '资料库存储空间不足。' :
          error instanceof TypeError ? '请选择 UTF-8 编码的文本。' : error.message;
      }
    };
    byId('library-remove').onclick = () => {
      if (select.value && window.confirm('从本机资料库移除这份资料？原文件会保留。')) {
        localStorage.removeItem(select.value);
        refresh();
      }
    };
    byId('library-plan').onclick = async () => {
      const item = read();
      if (!item) return;
      byId('library-plan').disabled = true;
      try {
        if (await startPlan(makePlan(item.name, reader))) dialog.close();
        else message.textContent = '草稿尚未保存，请重试。';
      } finally { byId('library-plan').disabled = false; }
    };
  }
  return {setup, makePlan};
})();
if (typeof module === 'object') module.exports = StudyMaterialLibrary;
