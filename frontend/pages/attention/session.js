'use strict';

const AttentionSession = (() => {
  const rhythm = typeof module === 'object' ? require('./rhythm.js') : AttentionRhythm;
  const modes = {
    explore: { name: '发散探索', note: '沿着问题展开，把临时想法留在旁支。', step: '先探索哪一个问题？' },
    recall: { name: '学习回忆', note: '先用自己的话回忆，再决定是否看线索。', step: '打算回忆哪一段内容？' },
    deliver: { name: '完成交付', note: '把交付物和验收条件放在眼前。', step: '先完成哪一小块交付物？' }
  };
  const groups = ['待整理', '主线', '材料', '旁支'];
  const key = 'traceattention.workspace.v1';

  function entries(text) {
    return text.split(/\r?\n/).filter(line => line.trim()).map(raw => ({raw, group: '待整理'}));
  }

  function suggest(items) {
    return items.map(({raw}, index) => /稍后|另外|顺便|担心|想起/.test(raw) ? '旁支'
      : /资料|参考|链接|文献/.test(raw) ? '材料' : index === 0 ? '主线' : '待整理');
  }

  function start({mode, goal, step, success, items, queue=[]}, now = Date.now()) {
    if (!Object.hasOwn(modes, mode) || !goal.trim() || !step.trim()) throw Error('请填写目标和下一步。');
    return {mode, goal: goal.trim(), step: step.trim(), success: success.trim(), items, queue: [...queue], skipped: [],
      started: now, rhythm: [], previous: '', branches: items.filter(item => item.group === '旁支').map(item => item.raw),
      completed: [], changes: [], undoStep: null, recall: '', clue: '', corrections: [], progress: '', checks: [], reminderLog: [], reminders: {timed:0, activity:0, answered:0}, settings:{minutes:0, sustained:false}, vision: visionCounts(), activity: emptyActivity()};
  }

  function completeStep(session, next, skipCount=0, intent, endRound=!next.trim()) {
    const queue=session.queue.slice(skipCount);
    const skipped=[...session.skipped,...session.queue.slice(0,skipCount)];
    const changes=[...(session.changes || [])];
    let undoStep=null;
    next=next.trim();
    if(next && queue.length){
      if(next!==queue[0]){
        if(!['insert','replace'].includes(intent))throw Error('请选择插入或替换原步骤。');
        undoStep=queue[0];
        changes.push(intent==='insert' ? '在「'+queue[0]+'」前插入「'+next+'」' : '将「'+queue[0]+'」替换为「'+next+'」');
      }
      if(!undoStep || intent==='replace')queue.shift();
    }else if(next)changes.push('追加「'+next+'」');
    if(endRound && next)queue.unshift(next);
    return {...session, previous:session.step, completed:[...session.completed,session.step],
      step:endRound?session.step:next, separateStep:!endRound && queue.includes(next), queue, skipped, changes,
      undoStep:!endRound && undoStep ? {original:undoStep,intent} : null, finishedStep:endRound};
  }

  function undoChange(session) {
    if(!session.undoStep)return session;
    const {original,intent}=session.undoStep;
    return {...session,step:original,queue:intent==='insert'?session.queue.slice(1):session.queue,
      changes:[...session.changes,'撤销'+(intent==='insert'?'插入':'替换')+'，恢复「'+original+'」'],undoStep:null};
  }

  function anchorMatches(session,next) {
    const name=next.trim();
    if(name===session.step && session.separateStep)return [];
    return session.queue.flatMap((step,index)=>step.trim()===name?[index]:[]);
  }

  function anchor(session, previous, next, now = Date.now(), choice) {
    next=next.trim();
    if (!next) throw Error('请写下回来时要做的第一步。');
    const matches=anchorMatches(session,next);
    const result={...session,rhythm:rhythm.clean(session.rhythm),vision:visionCounts(session.vision),previous:previous.trim(),pauseNote:previous.trim(),step:next,saved:now,
      changes:[...(session.changes || [])]};
    if(matches.length && choice!=='separate'){
      if(!matches.includes(choice))throw Error('请选择要续接的同名步骤。');
      result.skipped=[...session.skipped,session.step,...session.queue.slice(0,choice)];
      result.queue=session.queue.slice(choice+1);
      result.changes.push('续接到「'+next+'」，跳过 '+(choice+1)+' 步');
      result.undoStep=null;
    }else if(next!==session.step || choice==='separate'){
      result.changes.push('将当前步骤「'+session.step+'」改为「'+next+'」'+(choice==='separate'?'，保留同名后续步骤':''));
      result.undoStep=null;
    }
    result.separateStep=result.queue.includes(next);
    return result;
  }

  function remaining(session) {
    return session.finishedStep ? [...session.queue] : [session.step,...session.queue];
  }

  // Only confirmed task structure belongs in crash recovery. Raw inbox entries,
  // permission choices, window observations and unfinished notes are excluded.
  function activeTask(session) {
    const {started,mode,goal,success,previous,step,completed,skipped,queue,branches}=session;
    return {started,mode,goal,success,previous,step,completed:[...completed],skipped:[...skipped],
      queue:[...queue],branches:[...branches],changes:[...(session.changes || [])],
      separateStep:!!session.separateStep,undoStep:session.undoStep && {...session.undoStep}};
  }

  function recover(task, anchor) {
    const base=anchor?.started===task.started ? restore(anchor) :
      start({...task,items:[]},task.started);
    return {...base,...structuredClone(task)};
  }

  function taskTemplate({mode,goal,step,queue=[],success=''}) {
    return {mode,goal,step,queue:[...queue],success};
  }

  const starters=[
    taskTemplate({mode:'deliver',goal:'写一份初稿',step:'列出想表达的三个要点',queue:['写出第一段','通读并修改']}),
    taskTemplate({mode:'recall',goal:'读一段材料',step:'选一小节读完',queue:['合上材料，用自己的话解释','回看不确定的地方']}),
    taskTemplate({mode:'explore',goal:'处理手头待办',step:'选出最先要处理的一件事',queue:['执行第一个动作','核对结果']})
  ];

  function recentTasks(data) {
    const choices=[...(data.recent || [])];
    for(const r of data.reports || []) {
      const mode=Object.keys(modes).find(key=>modes[key].name===r.mode);
      const step=r.completed?.[0] || r.step;
      if(!mode || !r.goal || !step || choices.some(x=>x.goal===r.goal && x.mode===mode))continue;
      const steps=[...(r.completed || [])];
      if(r.step && steps.at(-1)!==r.step)steps.push(r.step);
      choices.push(taskTemplate({mode,goal:r.goal,step,queue:[...steps.slice(1),...(r.queue || [])],success:r.success}));
      if(choices.length>=5)break;
    }
    return choices.slice(0,5);
  }

  function read(storage) {
    const value = JSON.parse(storage.getItem(key) || '{}');
    return {backup:value?.backup && Object.hasOwn(modes,value.backup.mode) ? value.backup : null,
      active:value?.active && Object.hasOwn(modes,value.active.mode) && value.active.step ? value.active:null,
      recent:Array.isArray(value?.recent)?value.recent:[],anchor: value?.anchor && Object.hasOwn(modes, value.anchor.mode) ? value.anchor : null,
      reports: Array.isArray(value?.reports) ? value.reports : []};
  }

  function write(storage, changes) {
    const data = {...read(storage), ...changes};
    storage.setItem(key, JSON.stringify(data));
    return data;
  }

  function visionCounts(source) {
    const counts={samples:0, aligned:0, mixed:0, off_task:0, uncertain:0, errors:0};
    for (const key of Object.keys(counts)) {
      if (Number.isSafeInteger(source?.[key]) && source[key]>=0) counts[key]=source[key];
    }
    return counts;
  }

  function emptyActivity() {
    return {attempts: 0, valid: 0, switches: 0, workbench: 0};
  }

  function restore(anchor) {
    return {...structuredClone(anchor), rhythm:rhythm.clean(anchor.rhythm), changes:[...(anchor.changes || [])], vision:visionCounts(anchor.vision), queue:[...(anchor.queue || [])], skipped:[...(anchor.skipped || [])], activity: {...emptyActivity(), ...anchor.activity},
      reminderLog: structuredClone(anchor.reminderLog || []),
      reminders: {timed:0, activity:0, answered:0, ...anchor.reminders},
      settings: {minutes:0, sustained:false, ...anchor.settings},
      checks: [...(anchor.checks || [])]};
  }

  // 只在内存保留最近一次外部窗口，恢复或重新启用后重新建立比较基准。
  function observe(activity, previous, result, hostFocused = false) {
    if (result?.status !== 'ok' || !result.app?.trim()) return {previous, kind: 'empty'};
    activity.valid++;
    if (hostFocused || /^(TraceAttention(?: Native)?|Yuns桌面助手)$/i.test(result.app) ||
        (/^electron$/i.test(result.app) && /traceattention/i.test(result.title || ''))) {
      activity.workbench++;
      return {previous, kind: 'workbench'};
    }
    const current = {app: result.app, title: result.title || ''};
    const changed = Boolean(previous && (previous.app !== current.app || previous.title !== current.title));
    if (changed) activity.switches++;
    return {previous: current, kind: changed ? 'switch' : 'external'};
  }

  function recordReminder(session, reason, now=Date.now()) {
    if (!['timed','activity','visual'].includes(reason)) return;
    session.reminders[reason]=(session.reminders[reason] || 0)+1;
    const entry={reason,triggeredAt:now,answeredAt:null};
    if(reason==='visual' && session.rhythm?.length)entry.rhythmIndex=session.rhythm.length-1;
    session.reminderLog.push(entry);
  }

  function answerReminder(session, response, keep, now=Date.now()) {
    const entry=session.reminderLog.at(-1);
    if (!entry || entry.answeredAt!==null) return;
    entry.answeredAt=now;
    if (keep) entry.response=response;
    session.reminders.answered++;
  }

  function report(session, notes, now = Date.now(), followup = '') {
    return {saved: now, rhythm:rhythm.clean(session.rhythm), started: session.started, goal: session.goal, mode: modes[session.mode].name, progress: session.progress,
      notes, pauseNote:session.pauseNote || '', followup:followup.trim(), remaining:remaining(session), changes:[...(session.changes || [])], completed: [...session.completed], recall: session.recall, branches: [...session.branches],
      success: session.success, corrections: [...session.corrections], checks: [...session.checks],
      queue: [...session.queue], skipped:[...session.skipped], step: session.step, vision:visionCounts(session.vision), activity: {...session.activity}, reminders: {...session.reminders}, reminderLog: structuredClone(session.reminderLog)};
  }

  // A candidate begins only after a real switch. Gaps greater than two samples
  // invalidate continuity. Names and titles stay in the controller's RAM.
  function sustainedCandidate(candidate, kind, now) {
    if (kind === 'switch') return {since: now, latest: now, ready: false};
    if (!candidate || kind !== 'external' || now-candidate.latest > 20000) return null;
    return {...candidate, latest: now, ready: now-candidate.since >= 60000};
  }

  function sampleAllowed(session, screen, enabled) {
    return Boolean(session && screen === 'work' && enabled);
  }
  const reviewPlanKey='traceattention.review-plan.v1';
  return {rhythm, modes, groups, starters,reviewPlanKey,activeTask,recover,taskTemplate,recentTasks,entries, suggest, start, anchor, anchorMatches, undoChange, remaining, read, write, sampleAllowed, restore, observe, report, sustainedCandidate, completeStep, recordReminder, answerReminder};
})();
if (typeof module !== 'undefined') module.exports = AttentionSession;
