'use strict';
(() => {
  const area = document.getElementById('records');
  const esc = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const count = value => Number.isFinite(value) ? value : '—';
  const date = value => Number.isFinite(value) ? new Date(value).toLocaleString('zh-CN') : '';
  const text = (label,value) => value ? '<h2>'+label+'</h2><p>'+esc(value)+'</p>' : '';
  const list = (label,items) => Array.isArray(items) && items.length ?
    '<h2>'+label+'</h2><ul>'+items.map(item=>'<li>'+esc(item)+'</li>').join('')+'</ul>' : '';
  const rhythm = row => row.rhythm?.length ? '<h2>我的节奏</h2>'+RhythmChart.chart(row.rhythm) : '';
  const reviewLink=row=>Number.isSafeInteger(row.started) && row.started>0?
    '<button hidden class="round-review" type="button" data-study-id="'+row.started+'">查看本轮注意力回顾 ›</button>':'';
  // Check IDs only. A saved task may have no journal, or its file may have been removed.
  async function showAvailableLinks(){
    const links=area.querySelectorAll('[data-study-id]');
    if(!links.length || !window.traceattentionSettings?.memoryList)return;
    try{
      const {sessions}=await window.traceattentionSettings.memoryList();
      const available=new Set(sessions);
      for(const link of links)link.hidden=!available.has(Number(link.dataset.studyId));
    }catch{ /* Task reports are still available independently. */ }
  }
  function report(row,index) {
    const reminders=row.reminders, activity=row.activity;
    const events=Array.isArray(row.reminderLog) ? row.reminderLog.map(item=>{
      const reason=({timed:'定时检查',activity:'切换后持续停留',visual:'视觉核对'})[item.reason] || '注意力检查';
      return date(item.triggeredAt)+' · '+reason+' · '+(item.answeredAt ?
        (date(item.answeredAt)+' '+(item.response || '已处理')) : '未回应');
    }) : [];
    const vision=row.vision;
    const showVision=vision && (vision.samples>0 || vision.errors>0);
    const visualReminders=Number.isSafeInteger(reminders?.visual) ? reminders.visual : 0;
    const hasPlan=Array.isArray(row.remaining);
    const progress=hasPlan?'<span class="progress"><b>已完成 '+(row.completed?.length || 0)+'</b><b>跳过 '+(row.skipped?.length || 0)+'</b><b>待做 '+row.remaining.length+'</b></span>':'';
    const totals=[];
    if (showVision) totals.push('屏幕分析 '+count(vision.samples)+' 次');
    if (activity?.attempts>0 && Number.isFinite(activity.valid)) totals.push('有效采样 '+activity.valid+' 次');
    if (activity?.attempts>0 && Number.isFinite(activity.switches)) totals.push('窗口切换 '+activity.switches+' 次');
    if ((reminders?.timed || reminders?.activity || visualReminders) && [reminders?.answered,reminders?.timed,reminders?.activity].every(Number.isFinite)) {
      totals.push('提醒已回应 '+reminders.answered+' / '+(reminders.timed+reminders.activity+visualReminders));
    }
    const observations=totals.length ? totals.join(' · ') : '本轮没有采样和提醒统计';
    return '<details data-record="'+esc(row.saved ?? index)+'"><summary>'+esc(row.goal || '未命名任务')+
      '<small>'+esc([date(row.saved),row.mode].filter(Boolean).join(' · '))+'</small>'+progress+'<span class="observations">'+esc(observations)+'</span></summary>'+
      reviewLink(row)+text('下次从这里继续',row.followup)+text('回顾',row.notes)+text('上次离开前',row.pauseNote)+
      list('已完成的步骤',row.completed)+(hasPlan?list('待做步骤',row.remaining):text('结束时的步骤',row.step)+list('剩余步骤',row.queue))+
      list('已跳过',row.skipped)+list('计划变更',row.changes)+
      rhythm(row)+text('提醒',events.length>0 && reminders && '定时 '+count(reminders.timed)+' 次，持续活动 '+count(reminders.activity)+' 次'+(visualReminders?'，视觉核对 '+visualReminders+' 次':'')+'，已回应 '+count(reminders.answered)+' 次')+
      list('提醒与回应',events)+text('活动采样',activity?.attempts>0 && '有效 '+count(activity.valid)+' 次 / 尝试 '+count(activity.attempts)+' 次，工作台 '+count(activity.workbench)+' 次，外部切换 '+count(activity.switches)+' 次')+
      text('AI 屏幕分析 · 仅供核对',showVision && '分析 '+count(vision.samples)+' 次，相关 '+count(vision.aligned)+' 次，多种活动 '+count(vision.mixed)+' 次，可能偏离 '+count(vision.off_task)+' 次，不确定 '+count(vision.uncertain)+' 次，失败 '+count(vision.errors)+' 次')+
      text('成功线索',row.success)+text('交付进展',row.progress)+text('自由回忆',row.recall)+
      list('暂存旁支',row.branches)+list('我保留的核对',row.checks)+list('我的活动说明',row.corrections)+'</details>';
  }
  function refresh() {
    try {
      const {reports:rows,active,anchor}=AttentionSession.read(localStorage);
      const open=new Set([...area.querySelectorAll('details[open]')].map(el=>el.dataset.record));
      const live=active ? '<section id="active-task"><h2>进行中的任务</h2><strong>'+esc(active.goal)+'</strong>'+
        text('当前步骤',active.step)+list('已跳过',active.skipped)+list('后续步骤',active.queue)+list('已完成',active.completed)+'</section>' : '';
      const paused=anchor && (!active || active.started!==anchor.started) ?
        '<section id="paused-task"><h2>已暂存的任务</h2><strong>'+esc(anchor.goal)+'</strong>'+
        text('离开前的进展',anchor.previous)+text('回来后的第一步',anchor.step)+list('已完成',anchor.completed)+list('已跳过',anchor.skipped)+list('后续步骤',anchor.queue)+rhythm(anchor)+reviewLink(anchor)+'</section>' : '';
      area.innerHTML=live+paused+'<h2>已保存的回顾</h2>'+(rows.length ? rows.map(report).join('') :
        '<div class="empty"><strong>还没有已保存的回顾</strong><p>结束一轮任务时，选择「保存到本机」即可在这里查看回顾。</p></div>');
      void showAvailableLinks();
      area.querySelectorAll('details').forEach(el=>{el.open=open.has(el.dataset.record);});
    } catch {area.textContent='无法读取本机记录。';}
  }
  window.addEventListener('storage',refresh);
  window.addEventListener('focus',refresh);
  refresh();
})();
