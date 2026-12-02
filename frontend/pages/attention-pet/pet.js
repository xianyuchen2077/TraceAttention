document.getElementById('pet').addEventListener('click', () => {
  window.traceattention.openPanel();
});

document.querySelector('.handle').addEventListener('pointerdown', event => {
  if (event.button === 0) window.traceattention.startDrag?.();
});

const labels = {idle: '待开始', off: '检测关闭', waiting: '等待读取', sampling: '检测中', denied: '未获授权', unavailable: '检测不可用', paused: '已暂停'};
window.traceattention.onStatus?.(({state, reminder}) => {
  if (!Object.prototype.hasOwnProperty.call(labels, state)) return;
  const badge = document.getElementById('status');
  const button = document.getElementById('pet');
  badge.hidden = state === 'idle' && !reminder;
  badge.dataset.kind = reminder ? 'reminder' : state;
  badge.textContent = reminder ? '待检查' : labels[state];
  button.title = reminder ? '打开待检查提醒' : labels[state] + ' · 展开或收起任务卡';
  button.setAttribute('aria-label', button.title);
});
