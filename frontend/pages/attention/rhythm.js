'use strict';

// A node records a change in the model's reading of the screen. User labels
// are independent. Neither labels nor reminders can start a new node.
const AttentionRhythm = (() => {
  const scenes = {aligned:'画面相关', mixed:'多种活动', off_task:'可能无关', uncertain:'信息不足',
    progress:'有进展', explore:'在探索', loop:'反复尝试'};
  const marks = {working:'还在做', thinking:'在思考', exploring:'查资料', stuck:'卡住了', wandering:'走神了', resting:'在休息'};
  const modes = new Set(['explore','recall','deliver']);
  const known = (labels, key) => typeof key === 'string' && Object.hasOwn(labels,key);
  const validTime = at => Number.isSafeInteger(at) && at >= 0 && at <= 8640000000000000;

  function observe(session, scene, at = Date.now()) {
    if (!known(scenes,scene) || !modes.has(session.mode) || !validTime(at)) return;
    const nodes = session.rhythm ??= [];
    if (nodes.at(-1)?.scene !== scene) nodes.push({at,scene,mode:session.mode});
  }

  function mark(node, value) {
    if (!node) return;
    if (value === '') delete node.mark;
    else if (known(marks,value)) node.mark = value;
  }

  // Persist only the transition and an explicitly chosen label, never the
  // frame, provider response, window title, or a copy of every sample.
  function clean(nodes) {
    const result = [];
    if (Array.isArray(nodes)) for (const node of nodes) {
      if (!node || !known(scenes,node.scene) || !modes.has(node.mode) ||
          !validTime(node.at) || result.at(-1)?.scene === node.scene) continue;
      const copy = {at:node.at,scene:node.scene,mode:node.mode};
      mark(copy,node.mark);
      result.push(copy);
    }
    return result;
  }

  // Compare the same transition within the same task mode. Each saved
  // round contributes at most one vote, even when the user went back and forth.
  function history(nodes, reports) {
    const latest = nodes.at(-1);
    if (!latest) return null;
    const previous = nodes.at(-2)?.scene;
    const votes = new Map();
    let total = 0;
    for (const report of reports) {
      if (!Array.isArray(report?.rhythm)) continue;
      const match = report.rhythm.findLast((node,i,all) =>
        node?.mode === latest.mode && node.scene === latest.scene &&
        all[i-1]?.scene === previous && known(marks,node.mark));
      if (!match) continue;
      const vote = votes.get(match.mark) || {label:marks[match.mark],count:0,completed:0};
      vote.count++;
      if (Array.isArray(report.completed) && report.completed.length) vote.completed++;
      votes.set(match.mark,vote);
      if (++total === 20) break;
    }
    if (total < 3) return null;
    const majority = [...votes.values()].find(vote => vote.count > total/2);
    return majority ? {total,...majority} : null;
  }
  // Require additional evidence before interrupting a familiar, productive pattern.
  // A completed step on its own is not a label. Never rewrite an observation.
  function giveMoreTime(nodes, reports) {
    const prior = history(nodes,reports);
    return Boolean(prior && [marks.working,marks.thinking,marks.exploring].includes(prior.label)
      && prior.count * 3 >= prior.total * 2 && prior.completed * 2 >= prior.count);
  }
  return {scenes,marks,observe,mark,clean,history,giveMoreTime};
})();
if (typeof module !== 'undefined') module.exports = AttentionRhythm;
