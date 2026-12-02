(function () {
  'use strict';

  const canAttach = task => !!task?.id && !task.caseId && task.status !== 'completed';

  function create({api,button,escape,onChange,onNotice}) {
    let items=null,loadError='',listRequest=0;
    const metadata=new Map();

    async function request(operation,payload,errorMessage) {
      try {
        const result=await api.material(operation,payload);
        if(result?.ok)return result;
        return {ok:false,error:result?.error||errorMessage};
      } catch {
        return {ok:false,error:errorMessage};
      }
    }

    async function load() {
      const current=++listRequest;
      loadError='';
      onChange();
      const result=await request('list',{},'资料库暂时无法读取，请重试。');
      if(current!==listRequest)return;
      if(result.ok)items=result.data;
      else loadError=result.error;
      onChange();
    }

    async function importFile() {
      const result=await request('import',{},'资料导入失败，请重试。');
      if(!result.ok){onNotice(result.error);return null;}
      const item=result.data;
      if(!item)return null;
      ++listRequest;
      loadError='';
      items=[item,...(items||[]).filter(value=>value.id!==item.id)];
      onNotice(`已导入《${item.name}》。`);
      return item;
    }

    async function open(id) {
      const result=await request('open',{id},'资料暂时打不开，请重试。');
      if(!result.ok)onNotice(result.error);
      return result.ok;
    }

    function get(id) {
      return items?.find(item=>item.id===id)||metadata.get(id);
    }

    async function info(id) {
      const known=get(id);
      if(known)return known;
      const result=await request('info',{id},'资料信息暂时无法读取，请重试。');
      if(!result.ok||!result.data)return null;
      metadata.set(id,result.data);
      return result.data;
    }

    async function attach(task,id) {
      if(!canAttach(task))return null;
      const result=await request('attach',{taskId:task.id,id},'资料暂时无法关联，请重试。');
      if(!result.ok){onNotice(result.error);return null;}
      onNotice('当前任务的学习资料已更新。');
      return result.data.state;
    }

    function openButton(id,{name='',key='task',primary=false}={}) {
      return button('打开资料','material-open',{
        primary,attrs:`id="material-open-${escape(key)}" data-id="${escape(id)}"${name?` aria-label="打开资料：${escape(name)}"`:''}`
      });
    }

    function importButton(key) {
      return button('导入学习资料','material-import',{primary:true,attrs:`id="material-import-${key}"`});
    }

    function entry() {
      return `<div class="card material-entry"><div><h2>用自己的资料学习</h2><p class="muted">导入 PDF、Word、PowerPoint 或 Markdown。</p></div><div class="actions compact">${importButton('home')}${button('查看资料库','go-materials',{link:true})}</div></div>`;
    }

    function view(task) {
      const attachable=canAttach(task);
      const error=loadError?`<div class="error" role="alert"><p>${escape(loadError)}</p><div class="actions compact">${button('重新读取','material-retry',{attrs:'id="material-retry"'})}</div></div>`:'';
      const rows=items?.map(item=>{
        const inUse=task?.material?.libraryId===item.id;
        const label=task?.material?.libraryId?'替换当前任务的资料':'用于当前任务';
        const useButton=attachable&&!inUse?button(label,'material-attach',{
          attrs:`id="material-attach-${escape(item.id)}" data-id="${escape(item.id)}" aria-label="${label}：${escape(item.name)}"`
        }):'';
        const planButton=button('基于此课件拆解','material-plan',{
          attrs:`id="material-plan-${escape(item.id)}" data-id="${escape(item.id)}" aria-label="基于此课件拆解：${escape(item.name)}"`
        });
        return `<li class="material-library-item"><div class="grow"><h3>${escape(item.name)}</h3><p class="small">${escape(item.format.toUpperCase())}${inUse?' · 当前任务使用中':''}</p></div>
          <div class="actions compact">${openButton(item.id,{name:item.name,key:`library-${item.id}`})}${planButton}${useButton}</div></li>`;
      }).join('');
      return `<div class="card material-library"><div class="material-library-header"><div>${importButton('library')}${attachable?button('返回当前任务','go-study',{link:true,classes:'material-return'}):''}</div>
        <p class="small">支持 PDF、Word、PowerPoint 和 Markdown。Office 资料预览需要本机安装对应的 Microsoft Office 应用，也可以先转换成 PDF。</p>
        ${attachable?`<p class="small material-library-task">当前任务 <strong>${escape(task.title)}</strong></p>`:''}</div>
        ${error}${rows?`<ul class="material-library-list" aria-label="本机学习资料">${rows}</ul>`:items&&!loadError?'<div class="empty"><p>还没有导入资料。选择本机文件就能开始。</p></div>':!loadError?'<p role="status">正在读取资料库……</p>':''}</div>`;
    }

    return {load,importFile,open,get,info,attach,openButton,entry,view};
  }

  window.StudyPetMaterialLibrary={create};
})();
