(async function verifyTraceAttentionFlow() {
  const result = {steps: [], sampling: {status: 'unrequested', attempts: 0, successful: 0, failed: 0}};
  const query = selector => document.querySelector(selector);
  const action = name => query('[data-action="' + name + '"]');
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  function click(name) {
    const control = action(name);
    check(control && !control.disabled, 'Missing action ' + name);
    control.click();
  }
  function fill(id, value) {
    const input = document.getElementById(id);
    check(input, 'Missing field ' + id);
    input.value = value;
    input.dispatchEvent(new Event('input', {bubbles:true}));
  }
  const goal = '验收本机注意力工作流';
  const next = '核对恢复后的第一步';
  try {
    fill('raw', goal+'\n参考材料');
    click('plan');
    click('suggest');
    click('choose-mode');
    query('[data-mode="explore"]').click();
    check(query('#goal')?.value === goal, 'Inbox item did not become a goal');
    click('choose-step');
    fill('step', '记录本轮目标');
    fill('queue', '复核边界\n记录结论');
    click('setup');
    const verifyHidden = typeof window.traceattention?.verifyHiddenReminder === 'function';
    if (verifyHidden) query('#frequency').value = '1';
    click('start');
    check(action('check'), 'Session did not start');
    result.steps.push('task-started');
    if (verifyHidden) {
      result.hiddenReminder = {passed:false};
      const proof = await window.traceattention.verifyHiddenReminder();
      Object.assign(result.hiddenReminder, proof);
      check(proof.hiddenSeconds >= 58 && proof.hiddenSeconds <= 84, 'Hidden reminder missed one-minute deadline');
      check(proof.nativeTicks > 0 && proof.badge === '待检查' && proof.panelOpened, 'Missing hidden native tick, badge or opened panel');
      const opened = Date.now() + 2000;
      while (!action('continuing') && Date.now() < opened) await new Promise(resolve => setTimeout(resolve, 50));
      check(action('continuing'), 'Cat click did not open the pending check');
      click('continuing');
      check(action('work-menu'), 'Reminder response did not return to task');
      click('work-menu');
      click('work-timer');
      const frequency = query('#frequency');
      check(frequency, 'Missing reminder interval control');
      frequency.value = '0';
      frequency.dispatchEvent(new Event('change', {bubbles:true}));
      click('work-current');
    }

    check(query('#live-summary') && action('sampling'), 'Missing direct detection status');
    click('sampling');
    click('work-menu');
    click('work-samples');
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      // Inspect only the status and numeric counters, never the displayed activity.
      const status = query('#samples p:first-child')?.textContent || '';
      const numbers = query('#samples p:nth-child(2)')?.textContent.match(/(\d+) 次有效 \/ (\d+) 次尝试/);
      if (numbers) {
        result.sampling.successful = Number(numbers[1]);
        result.sampling.attempts = Number(numbers[2]);
        result.sampling.failed = Number(numbers[2]) - Number(numbers[1]);
      }
      if (result.sampling.successful) result.sampling.status = 'sampled';
      else if (status.includes('权限未授予')) result.sampling.status = 'denied';
      else if (/无法采样|不可用/.test(status)) result.sampling.status = 'unavailable';
      else if (query('#notice')?.textContent) result.sampling.status = 'error';
      if (result.sampling.status !== 'unrequested') break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (result.sampling.status === 'unrequested') result.sampling.status = 'timeout';
    if (action('sampling')?.textContent === '关闭采样') click('sampling');

    click('work-current');
    click('check');
    click('help');
    fill('suggestion', '把目标拆成一个可检查的步骤');
    click('apply-help');
    check(query('.focus h2')?.textContent === '把目标拆成一个可检查的步骤', 'Manual check did not update the step');
    result.steps.push('manual-check');

    click('work-menu');
    click('pause');
    fill('previous', '已拆解目标');
    fill('next', next);
    click('save-anchor');
    click('load');
    check(query('#next')?.value === next, 'Saved anchor did not retain its next step');
    click('resume');
    check(query('.focus h2')?.textContent === next, 'Anchor was not resumed');
    result.steps.push('anchor-restored');

    click('complete');
    check(query('#next')?.value === '复核边界', 'Queue was not restored with the anchor');
    click('skip-queued');
    check(query('#next')?.value === '记录结论', 'Skipping did not preview the next item');
    fill('next','记录复核结论');
    click('next');
    check(query('.focus h2')?.textContent === '记录复核结论', 'Edited next item missing');
    result.steps.push('task-queue');
    click('complete');
    click('finish-step');
    check(action('save-report') && action('skip-report'), 'Missing report save or skip choice');
    fill('notes', '验收完成');
    click('save-report');
    click('reports');
    check([...document.querySelectorAll('details')].some(item =>
      item.textContent.includes(goal) && item.textContent.includes('验收完成')), 'Saved report missing');
    if (verifyHidden) {
      const report = [...document.querySelectorAll('details')].find(item => item.textContent.includes(goal));
      check(/定时 1 次，持续活动 0 次，已回应 1 次/.test(report?.textContent || ''), 'Timed reminder source or response count incorrect');
      Object.assign(result.hiddenReminder, {source:'timed', timed:1, activity:0, answered:1, passed:true});
      result.steps.push('hidden-timed-reminder');
    }
    result.steps.push('report-saved');

    click('home');
    click('plan');
    query('[data-mode="deliver"]').click();
    fill('goal', '核对跳过保存');
    click('choose-step');
    fill('step', '结束临时任务');
    click('setup');
    click('start');
    click('work-menu');
    click('end');
    click('skip-report');
    click('reports');
    check(![...document.querySelectorAll('details')].some(item =>
      item.textContent.includes('核对跳过保存')), 'Skipped report was retained');
    click('home');
    check(query('#raw') && action('plan'), 'Companion home missing');
    result.steps.push('report-skipped');
    result.ok = true;
  } catch (error) {
    result.ok = false;
    result.error = error.message;
  }
  return result;
})
