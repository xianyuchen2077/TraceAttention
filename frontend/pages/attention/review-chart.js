'use strict';

// Use the recorded classifications, not the rhythm timeline (it merges consecutive states).
const ReviewChart=(()=>{
  const labels=['相关','多种活动','可能偏离','无法判断'];
  const keys=['aligned','mixed','off_task','uncertain'];
  const valid=n=>Number.isSafeInteger(n) && n>=0;
  const number=n=>valid(n)?n:null;
  const sum=values=>values.reduce((a,b)=>a+b,0);
  function metrics(doc,saved){
    const row=valid(doc.started) && doc.started===saved?.started?saved:null;
    const {vision,activity,reminders,rhythm}=row||{};
    const totals=keys.map(key=>vision?.[key]);
    const entries=Array.isArray(doc.entries)?doc.entries:[];
    const logged=labels.map(label=>entries.filter(entry=>entry?.label===label).length);
    const full=valid(vision?.samples) && vision.samples>0 && totals.every(valid) &&
      sum(totals)===vision.samples && vision.samples>=sum(logged);
    const counts=full?totals:logged;
    const total=sum(counts);
    const external=valid(activity?.valid) && valid(activity.workbench??0) && activity.valid> (activity.workbench??0);
    const switches=external && valid(activity.switches) && activity.switches<activity.valid-(activity.workbench??0)
      ?activity.switches:null;
    const triggers=[reminders?.activity,reminders?.visual??0,reminders?.timed];
    const reasons=triggers.every(valid) && valid(sum(triggers))?triggers:null;
    const answered=reasons && valid(reminders.answered) && reminders.answered<=sum(reasons)?reminders.answered:null;
    const marked=Array.isArray(rhythm)?rhythm.filter(item=>item?.mark==='wandering').length:null;
    return {counts,total,offTask:total?counts[2]:null,errors:number(vision?.errors),switches,marked,reasons,answered,
      source:full?'任务统计':doc.truncated?'最近 '+total+' 条观察':'本地观察记录'};
  }

  function percentage(n,total){
    const value=n/total*100;
    return (value>0 && value<0.1?'<0.1':value<100 && value>99.9?'>99.9':Number(value.toFixed(1)))+'%';
  }
  function metric(key,title,count){
    return '<div><dt>'+title+'</dt><dd>'+(count===null?'<small>未记录</small>':
      '<b data-value="'+key+'">'+count+'</b> 次')+'</dd></div>';
  }
  function distribution({counts,total,errors}){
    const failed=errors?' · 失败 '+errors+' 次（另计）':'';
    const title='<h3>AI 画面判断</h3>';
    if(!total)return title+'<p>暂无有效判断'+failed+'</p>';
    let offset=0;
    const slices=counts.map((value,i)=>{
      if(!value)return '';
      const part=100*value/total;
      const result='<circle class="slice-'+i+'" cx="60" cy="60" r="51" pathLength="100" stroke-dasharray="'+
        part+' 100" stroke-dashoffset="-'+offset+'"/>';
      offset+=part;
      return result;
    }).join('');
    const legend=counts.map((count,i)=>'<li><i class="slice-'+i+'" aria-hidden="true"></i><span>'+
      labels[i]+'</span><b>'+count+' 次</b><span>'+percentage(count,total)+'</span></li>').join('');
    return title+'<div class="review-distribution"><div class="review-ring">'+
      '<svg viewBox="0 0 120 120" aria-hidden="true">'+slices+'</svg><b>'+total+'</b><span>次判断</span></div>'+
      '<ul class="review-legend">'+legend+'</ul></div>'+
      (failed?'<p>成功 '+total+' 次'+failed+'</p>':'');
  }
  function reminders({reasons,answered}){
    if(!reasons)return '';
    const names=['窗口切换后停留','AI 核对','定时提醒'];
    const total=sum(reasons);
    if(!total)return '<div class="review-triggers"><h3>提醒来源</h3><p>本轮没有触发提醒。</p></div>';
    const bars=reasons.map((count,i)=>'<li><span>'+names[i]+'</span>'+
      '<svg aria-hidden="true" viewBox="0 0 100 8" preserveAspectRatio="none"><rect width="'+(100*count/total)+'" height="8"/></svg>'+
      '<b>'+count+' 次</b></li>').join('');
    return '<div class="review-triggers"><h3>提醒来源 <span>共 '+total+' 次'+
      (answered===null?'':' · 已回应 '+answered+' 次')+'</span></h3><ul>'+bars+'</ul></div>';
  }
  // All markup uses static labels and validated numeric counts, never raw journal text.
  function render(doc,row){
    const data=metrics(doc,row);
    if(!data.total && !data.errors && data.switches===null && !data.marked && !data.reasons)return '';
    return '<figure class="review-stats"><figcaption>本轮注意力数据<span>AI 判断来源 · '+data.source+'</span></figcaption>'+
      '<dl>'+metric('switches','窗口切换',data.switches)+metric('off_task','AI 可能偏离',data.offTask)+
      metric('marked','走神标记',data.marked)+'</dl>'+
      distribution(data)+reminders(data)+
      '<p class="stats-note">AI 按画面计次，连续多张可能属于同一次偏离。占比不代表时长。</p>'+
      '<details><summary>查看统计口径</summary>'+
      '<p>窗口切换指采样时发现前台应用或窗口标题变化。切换窗口不一定是走神。窗口切换后持续停留触发的提醒单独计数。</p>'+
      '<p>走神标记只统计「我的节奏」里由你标为「走神了」的节点。AI 核对也可能由反复尝试触发。</p>'+
      '<p>AI 占比按成功判断次数计算，包含无法判断的画面。优先使用本轮任务统计，缺少完整统计时仅计算可读取的本地观察。未记录表示缺少对应数据。</p></details></figure>';
  }
  return {metrics,render};
})();
if(typeof module==='object')module.exports=ReviewChart;
