'use strict';

const pet = document.getElementById('pet');
const portrait = pet.querySelector('img');
const badge = document.getElementById('status');
const labels = {
  idle: '待开始', off: '检测关闭', waiting: '等待读取', sampling: '检测中',
  denied: '未获授权', unavailable: '检测不可用', paused: '已暂停'
};

if (pet instanceof HTMLButtonElement) {
  const bridge = window.traceattention;
  let press = null;
  let suppressClick = false;

  pet.addEventListener('click', event => {
    if (!suppressClick || event.detail === 0) bridge.openPanel();
  });
  pet.addEventListener('pointerdown', event => {
    if (!bridge.moveDrag || press || !event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    press = {id: event.pointerId, x: event.screenX, y: event.screenY, moved: false};
    pet.setPointerCapture(press.id);
    bridge.startDrag(event.clientX / window.innerWidth, event.clientY / window.innerHeight);
  });
  function track(event) {
    if (!press || press.id !== event.pointerId) return;
    if (!press.moved && Math.hypot(event.screenX - press.x, event.screenY - press.y) < 5) return;
    press.moved = true;
    pet.dataset.dragging = 'true';
    bridge.moveDrag(event.screenX, event.screenY);
  }
  function finish(event) {
    if (!press || (event.pointerId != null && event.pointerId !== press.id)) return;
    if (event.type === 'pointerup') track(event);
    suppressClick = press.moved || event.type !== 'pointerup';
    const {id} = press;
    press = null;
    delete pet.dataset.dragging;
    if (pet.hasPointerCapture(id)) pet.releasePointerCapture(id);
    bridge.endDrag();
  }
  pet.addEventListener('pointerup', finish);
  pet.addEventListener('pointercancel', finish);
  pet.addEventListener('lostpointercapture', finish);
  window.addEventListener('blur', finish);
  pet.addEventListener('pointermove', event => {
    if (press) { track(event); return; }
    if (event.pointerType !== 'mouse') return;
    const bounds = pet.getBoundingClientRect();
    const position = (event.clientX - bounds.left) / bounds.width;
    const lean = position < 0.36 ? 'left' : position > 0.64 ? 'right' : 'center';
    if (pet.dataset.lean !== lean) pet.dataset.lean = lean;
  });
  pet.addEventListener('pointerleave', () => { delete pet.dataset.lean; });
}

function expression({ state, reminder, reminderReason, visionActive, reaction }) {
  if (reminder) {
    if (reminderReason === 'visual') return {pose:'activity', label:'视觉待核对', hint:'要看看刚才的节奏吗？'};
    if (reminderReason === 'activity') return {pose:'activity', label:'切换待核对', hint:'切换后已停留约一分钟，点我核对当前任务'};
    return {pose:'timed', label:'待检查', hint:'定时提醒，点我核对当前任务'};
  }
  if (reaction === 'distracted') return {pose:'distracted', label:'慢慢来'};
  if (reaction === 'disconnected') return {pose:'unavailable', label:'连接未就绪'};
  if (visionActive) return {pose:'sampling', label:'屏幕分析中'};
  return {pose:state, label:labels[state]};
}

window.traceattention.onStatus?.(status => {
  if (!Object.hasOwn(labels, status.state)) return;
  const {pose, label, hint = label + ' · 展开或收起任务卡'} = expression(status);
  if (pet.dataset.pose !== pose) {
    pet.dataset.pose = pose;
    portrait.setAttribute('src', 'cat.svg#' + pose);
  }
  if (status.visionActive === true) pet.dataset.visionActive='true';
  else delete pet.dataset.visionActive;
  if (!badge) return; // The pointer companion only paints the shared pose.
  badge.dataset.kind = status.reminder ? 'reminder' : pose;
  badge.textContent = label;
  const trail = document.getElementById('trail');
  const nodes = status.trail || [];
  if (trail) {
    trail.hidden = !nodes.length;
    trail.replaceChildren(...nodes.map(scene => {
      const dot = document.createElement('i');
      dot.className = 'beat';
      dot.dataset.scene = scene;
      return dot;
    }));
  }
  const path = nodes.length ? ' · 画面变化 ' + nodes.map(key=>AttentionRhythm.scenes[key]).join(' → ') : '';
  pet.title = hint + path + '，按住猫身可拖动';
  pet.setAttribute('aria-label', hint + path);
});
