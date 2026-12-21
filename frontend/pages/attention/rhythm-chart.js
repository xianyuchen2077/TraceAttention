'use strict';

const RhythmChart = (() => {
  const {clean,scenes,marks,history} = AttentionRhythm;

  function hint(nodes, reports) {
    const prior = history(nodes,reports);
    if (!prior) return '';
    const {total,count,label,completed} = prior;
    const result = completed ? '，其中 ' + completed + ' 轮也完成过步骤' : '';
    return '<p class="rhythm-hint">同样的画面变化，你在过去 ' + total + ' 轮同类任务中有 ' +
      count + ' 轮标为「' + label + '」' + result + '。</p>';
  }

  function chart(source, editable=false) {
    const nodes = clean(source);
    if (!nodes.length) return '';
    const date = new Date(nodes[0].at).toDateString() !== new Date(nodes.at(-1).at).toDateString();
    const format = new Intl.DateTimeFormat('zh-CN', {
      ...(date ? {month:'numeric',day:'numeric'} : {}), hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false
    });
    const items = nodes.map(({at,scene,mark},i) => {
      const time = format.format(at);
      const label = editable ?
        '<select data-rhythm-index="' + i + '" aria-label="' + time + ' ' + scenes[scene] + '，我的标记">' +
        '<option value="">未标记</option>' + Object.entries(marks).map(([key,text]) =>
          '<option value="' + key + '"' + (key===mark?' selected':'') + '>' + text + '</option>').join('') +
        '</select>' : '<span>' + (marks[mark] || '—') + '</span>';
      return '<li><time>' + time + '</time><span class="beat-track" aria-hidden="true"><i class="beat" data-scene="' + scene + '"></i></span>' +
        '<span>' + scenes[scene] + '</span>' + label + '</li>';
    });
    return '<div class="rhythm-chart"><div class="rhythm-columns"><span>时间</span><span>AI 判断</span><span>我的标记</span></div>' +
      '<ol aria-label="画面判断变化，最近的在前">' + items.reverse().join('') + '</ol></div>';
  }
  return {hint,chart};
})();
