'use strict';
const StudyMemoryReader=(()=>{
  const bridge=window.traceattentionSettings;
  const el=id=>document.getElementById('memory-'+id);
  const select=el('select'),status=el('status'),body=el('content');
  let generation=0,displayed='';
  function discard(){
    return !StudyReview.dirty() || window.confirm('当前复盘有未保存的修改，放弃修改并重新读档？');
  }
  function node(tag,text){
    const result=document.createElement(tag);
    result.textContent=text;
    return result;
  }
  function workspace(){
    try{return AttentionSession.read(localStorage);}catch{return {};}
  }
  function roundContext(doc){
    const id=doc.started;
    const {reports=[],anchor,backup,active}=workspace();
    const row=reports.find(item=>item?.started===id) ||
      [anchor,backup].find(item=>item?.started===id && item.started!==active?.started);
    const round=el('round'),chartBox=document.getElementById('review-chart');
    chartBox.replaceChildren();
    // A classification-only journal can still be charted when there is no AI draft.
    (doc.review?chartBox:round).innerHTML=ReviewChart.render(doc,row);
    if(!row)return;
    const plan=node('details','');
    const remaining=row.remaining || [row.step,...(row.queue || [])].filter(Boolean);
    const groups=[['已完成',row.completed],['跳过',row.skipped],['待做',remaining]];
    plan.append(node('summary',groups.map(([title,list])=>title+' '+(list?.length || 0)).join('  ·  ')));
    for(const [title,items] of groups){
      if(Array.isArray(items) && items.length)plan.append(node('h2',title),node('p',items.join(' → ')));
    }
    if(row.notes)plan.append(node('h2','我的回顾'),node('p',row.notes));
    if(row.followup)plan.append(node('h2','下次行动'),node('p',row.followup));
    round.append(plan);
    const chart=RhythmChart.chart(row.rhythm);
    if(chart){
      const strip=node('div','');
      strip.className='round-chart';
      strip.innerHTML=chart; // RhythmChart only renders sanitized scene, time and label values.
      round.append(node('h2','我的节奏'),strip);
    }
  }
  function display(doc){
    body.replaceChildren();
    if(doc.status==='empty'){
      status.textContent='此档案不存在。点击「重新读档」更新列表。';return;
    }
    if(doc.status!=='ok')throw Error('Read failed');
    const {entries,goal,started}=doc;
    displayed=String(started);
    roundContext(doc);
    StudyReview.show(doc);
    status.textContent='study-'+started+'.md · '+(doc.truncated?'最近 ':'共 ')+entries.length+' 条'+
      (doc.truncated?'，完整内容请打开文件夹查看。':'');
    const front=document.createElement('section');
    front.append(node('strong',doc.review?'观察记录':goal));
    const last=entries.findLast(entry=>entry.summary);
    if(last)front.append(node('h2','最近的任务线索 · '+last.at),node('p',last.summary));
    else front.append(node('p','暂无可供复盘的有效摘要，本轮不会调用 AI。'));
    const timeline=document.createElement('ol');
    for(const entry of entries.slice().reverse()){
      const item=document.createElement('li');
      item.append(node('small',entry.at+'  ·  '+entry.label),node('h2',entry.step));
      if(entry.summary)item.append(node('p',entry.summary));
      timeline.append(item);
    }
    body.append(front,timeline);
  }
  async function read(){
    const ticket=++generation;
    body.replaceChildren();el('round').replaceChildren();
    StudyReview.hide();
    status.textContent='正在读取本地文件…';
    try{
      const doc=await bridge.memoryRead(Number(select.value));
      if(ticket===generation)display(doc);
    }catch{if(ticket===generation)status.textContent='无法读取注意力回顾，请检查文件和目录权限。';}
  }
  async function refresh(force=false,requested=0){
    if(StudyReview.dirty()){
      if(!force && (!requested || String(requested)===displayed))return;
      if(!discard())return;
    }
    el('round').replaceChildren();
    StudyReview.hide();
    const ticket=++generation;
    const selected=Number(select.value);
    select.disabled=true;select.replaceChildren();body.replaceChildren();
    status.textContent='正在查找本地回顾…';
    try{
      const value=await bridge.memoryList();
      if(ticket!==generation)return;
      if(value.status!=='ok')throw Error('List failed');
      const {sessions}=value;
      if(!sessions.length){
        status.textContent='尚无注意力回顾。在任务卡开启 AI 屏幕分析并勾选「本轮持续保存注意力回顾」，首次分析成功后会自动存档。';
        return;
      }
      const {active,anchor,backup,reports=[]}=workspace();
      const tasks=[active,anchor,backup,...reports].filter(Boolean);
      const goals=new Map(tasks.map(t=>[t.started,t.goal]));
      for(const id of sessions){
        const label=new Date(id).toLocaleString('zh-CN',{hour12:false})+(goals.has(id)?' · '+goals.get(id):'');
        const option=node('option',label);
        option.value=String(id);select.append(option);
      }
      select.disabled=false;
      if(requested && !sessions.includes(requested)){
        select.value='';
        status.textContent='这轮注意力回顾已移走或删除，请另选一轮。';
        return;
      }
      select.value=String(requested || [selected,active?.started].find(id=>sessions.includes(id)) || sessions[0]);
      await read();
    }catch{if(ticket===generation)status.textContent='无法读取本地目录，请检查访问权限。';}
  }
  el('refresh').onclick=()=>refresh(true);
  select.onchange=()=>{
    if(!discard()){select.value=displayed;return;}
    void read();
  };
  el('folder').onclick=async()=>{
    try{if((await bridge.memoryFolder()).status==='ok')return;}catch{}
    status.textContent='无法打开目录，请将任务记录窗口置于前台后重试。';
  };
  return {refresh};
})();
