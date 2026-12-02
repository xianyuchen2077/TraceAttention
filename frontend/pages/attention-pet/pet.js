'use strict';

const pet = document.getElementById('pet');
const portrait = pet.querySelector('img');
const badge = document.getElementById('status');
const labels = {
  idle: '待开始', off: '检测关闭', waiting: '等待读取', sampling: '检测中',
  denied: '未获授权', unavailable: '检测不可用', paused: '已暂停',
  timed: '待检查', activity: '切换待核对'
};

if (pet instanceof HTMLButtonElement) {
  pet.addEventListener('click', () => window.traceattention.openPanel());
  pet.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse') return;
    const bounds = pet.getBoundingClientRect();
    const position = (event.clientX - bounds.left) / bounds.width;
    const lean = position < 0.36 ? 'left' : position > 0.64 ? 'right' : 'center';
    if (pet.dataset.lean !== lean) pet.dataset.lean = lean;
  });
  pet.addEventListener('pointerleave', () => { delete pet.dataset.lean; });
  document.querySelector('.handle').addEventListener('pointerdown', event => {
    if (event.button === 0) window.traceattention.startDrag?.();
  });
}

window.traceattention.onStatus?.(({ state, reminder, reminderReason }) => {
  if (!Object.hasOwn(labels, state) || state === 'timed' || state === 'activity') return;
  const reminderPose = reminderReason === 'activity' ? 'activity' : 'timed';
  const pose = reminder ? reminderPose : state;
  if (pet.dataset.pose === pose) return;
  pet.dataset.pose = pose;
  portrait.setAttribute('src', 'cat.svg#' + pose);
  if (!badge) return; // The pointer companion only paints the shared pose.
  badge.dataset.kind = reminder ? 'reminder' : state;
  badge.textContent = labels[pose];
  const hint = pose === 'activity' ? '切换后已停留约一分钟，点我核对当前任务'
    : pose === 'timed' ? '定时提醒，点我核对当前任务'
    : labels[pose] + ' · 展开或收起任务卡';
  pet.title = hint;
  pet.setAttribute('aria-label', hint);
});
