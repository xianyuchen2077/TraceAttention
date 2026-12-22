'use strict';

const ResearchPanel=(()=>{
  const bridge=window.traceattentionSettings;
  const el=name=>document.getElementById('test-'+name);
  const scope=el('scope'),group=el('group'),toggle=el('toggle'),notice=el('notice');
  const date=ms=>new Date(ms).toLocaleString('zh-CN',{hour12:false});
  const status={recording:'记录中',interrupted:'意外中断',incomplete:'记录不完整',stopped:'已结束'};
  let active=null,page=0,ticket=0,loading=false,saving=false;
  function message(text,error=false){
    notice.textContent=text;
    notice.toggleAttribute('data-error',error);
  }
  function draw(data){
    const {rows,tests,total,limit}=data;
    active=data.active;
    el('status').textContent=active?'● '+active.participant+' 正在记录'+(active.summaries?' · 含摘要':''):'未在记录';
    el('setup').hidden=el('id-label').hidden=Boolean(active);
    toggle.textContent=active?'结束记录':'开始记录';
    if(data.failed)message('日志写入失败，部分事件可能缺失。请检查磁盘空间和目录权限。',true);
    scope.replaceChildren(new Option('全部场次 · '+tests.length,''));
    for(const t of tests)scope.add(new Option(t.participant+' · '+date(t.started_ms)+' · '+status[t.status],t.test_id));
    scope.value=data.test;
    el('export-hint').textContent=tests.length?
      '导出'+(scope.value?'该场次':'所有场次')+'的完整记录，包含全部事件类型和所有页。文件为明文，请核对范围。':'';
    el('sqlite').disabled=el('csv').disabled=!tests.length || saving;
    el('empty').hidden=Boolean(total);
    el('empty').textContent=tests.length?'当前筛选下没有事件。':'尚无测试数据。开始记录后，回到任务卡正常使用即可。';
    el('table').hidden=el('pages').hidden=!total;
    el('count').textContent='共 '+total+' 条 · 第 '+(page+1)+' / '+Math.ceil(total/limit)+' 页';
    el('prev').disabled=!page;
    el('next').disabled=(page+1)*limit>=total;
    el('rows').replaceChildren();
    for(const row of rows){
      const tr=el('rows').insertRow();
      const first=tr.insertCell(),person=document.createElement('small');
      first.textContent=date(row.at_ms);
      person.textContent=row.participant;
      first.append(person);
      tr.insertCell().textContent=row.label;
      const detail=tr.insertCell();
      detail.textContent=row.detail || '—';
      if(row.round_ms){
        const round=document.createElement('small');
        round.textContent='任务开始于 '+date(row.round_ms);
        detail.append(round);
      }
    }
  }
  async function refresh(first=false){
    if(first)page=0;
    const turn=++ticket;
    loading=toggle.disabled=true;
    try{
      // Use the latest test by default so different participants are not exported together by accident.
      const test=scope.options.length?scope.value:'latest';
      const data=await bridge.research('query',{test,group:group.value,page});
      if(turn!==ticket)return;
      if(data.status!=='ok')throw Error();
      draw(data);
    }catch{message('测试数据读取失败，请检查本机存储并刷新。',true);}
    finally{if(turn===ticket)loading=toggle.disabled=false;}
  }
  toggle.onclick=async()=>{
    if(loading)return;
    const stopping=Boolean(active);
    const participant=el('id').value.trim() || 'P-'+crypto.randomUUID().slice(0,8).toUpperCase();
    if(!stopping && (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,23}$/.test(participant) || /^sk-/i.test(participant))){
      message('编号以字母或数字开头，只能含字母、数字、短横线和下划线，最多 24 位。',true);
      return;
    }
    loading=toggle.disabled=true;
    try{
      const result=stopping?await bridge.research('stop',{id:active.id}):
        await bridge.research('start',{participant,summaries:el('summaries').checked});
      if(result.status!=='ok')throw Error();
      const id=stopping?active.id:result.active.id;
      scope.replaceChildren(new Option('本场测试',id));
      group.value='';el('id').value='';el('summaries').checked=false;
      message(stopping?'已停止记录，可导出本场数据。':'已开始。关闭记录窗口后，回到任务卡使用即可。');
    }catch{message('操作未完成，请核对当前记录状态。',true);}
    await refresh(true);
  };
  async function save(format){
    if(saving || loading)return;
    const test=scope.value;
    if(!test && !window.confirm('导出本机所有参与者的全部测试记录？文件可能包含 AI 摘要。'))return;
    saving=el('sqlite').disabled=el('csv').disabled=true;
    try{
      const result=await bridge.research('export',{format,test});
      if(result.status==='ok')message('已导出 '+result.file);
      else if(result.status!=='canceled')throw Error();
    }catch{message('导出失败，请选用可写入的新文件，保留文件扩展名。',true);}
    finally{saving=false;await refresh();}
  }
  el('sqlite').onclick=()=>save('sqlite');
  el('csv').onclick=()=>save('csv');
  el('folder').onclick=async()=>{
    try{if((await bridge.research('folder')).status==='ok')return;}catch{}
    message('无法打开数据库目录，请检查本机存储。',true);
  };
  group.onchange=scope.onchange=()=>{message('');void refresh(true);};
  el('prev').onclick=()=>{if(page>0){page--;void refresh();}};
  el('next').onclick=()=>{page++;void refresh();};
  el('refresh').onclick=()=>{message('');void refresh(true);};
  return {refresh};
})();
