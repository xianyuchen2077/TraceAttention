'use strict';

const StudyReview=(()=>{
  const api=window.traceattentionSettings;
  const field=name=>document.getElementById('review-'+name);
  const container=document.getElementById('review');
  const message=field('message'),feedback=field('save-status');
  let current=null,recipient=null,suggestion=null,dirty=false;
  function hide(){
    current=recipient=suggestion=null;
    dirty=false;
    container.hidden=true;
    field('consent').hidden=field('suggestion').hidden=true;
    field('preview').disabled=field('send').disabled=false;
    message.textContent=feedback.textContent='';
  }
  function fill(draft,source){
    field('source').textContent=source;
    field('overview').value=draft.overview;
    field('question').value=draft.question;
    field('steps').value=draft.steps.join('\n');
  }
  function show(doc){
    hide();
    if(!doc.review)return;
    current=doc;
    const {review,savedReview}=doc;
    field('goal').textContent=doc.goal;
    field('scope').textContent=review.count+' 条学习摘要 · '+review.topics+' 个页码或主题'+
      (doc.truncated?' · 仅依据最近的观察':'');
    field('repeats').textContent=review.lines.join('\n') || '暂未看到重复内容。';
    fill(savedReview || review,savedReview?'已保存的复盘':'本地复盘草稿');
    field('note').value=savedReview?.note || '';
    if(savedReview?.stale)message.textContent='原始记录有变化。下方是上次保存的复盘，可重新生成本地草稿再保存。';
    if(doc.reviewBlocked)feedback.textContent='复盘文件已在外部修改或无法读取。请先移走该文件再重新读档，应用会保留原件。';
    field('save').disabled=field('plan').disabled=Boolean(doc.reviewBlocked);
    container.hidden=false;
  }
  container.oninput=()=>{dirty=true;feedback.textContent='修改尚未保存。';};
  field('reset').onclick=()=>{
    if(dirty && !window.confirm('替换当前总结、自测和步骤？你的疑问会保留。'))return;
    fill(current.review,'本地复盘草稿');
    container.oninput();
  };
  field('preview').onclick=async()=>{
    const doc=current;
    message.textContent='';
    field('preview').disabled=true;
    field('suggestion').hidden=true;
    try{
      const config=await api.visionStatus();
      if(doc!==current)return;
      if(!config.configured){
        message.textContent='如需 AI 整理，请先到「API 设置」配置服务。也可以直接编辑本地草稿。';return;
      }
      recipient=config.revision;
      field('recipient').textContent=config.model+' · '+config.endpoint;
      field('samples').textContent=doc.review.samples.map(s=>s.id+'. '+s.text).join('\n');
      field('consent').hidden=false;
      field('cancel').focus();
    }catch{if(doc===current)message.textContent='暂时无法读取配置。';}
    finally{if(doc===current)field('preview').disabled=false;}
  };
  field('cancel').onclick=()=>{recipient=null;field('consent').hidden=true;};
  field('send').onclick=async()=>{
    const doc=current;
    if(!doc || recipient===null)return;
    const input={started:doc.started,digest:doc.review.digest,expectedRevision:recipient};
    field('cancel').onclick();
    field('preview').disabled=true;
    message.textContent='正在整理摘要…';
    try{
      const result=await api.memoryReview(input);
      if(doc!==current)return;
      if(result.status!=='ok'){
        const reason={changed:'档案有变化，请重新读档。',config_changed:'服务配置有变化，请重新预览。',
          auth_error:'服务没有接受密钥，请检查 API 设置。',invalid_response:'返回内容或引用不符合要求。',
          invalid_input:'摘要中可能含有密钥，未发送。'}[result.status] || 'AI 整理失败，请稍后重试。';
        message.textContent=reason+'当前草稿已保留。';return;
      }
      suggestion=result.draft;
      const sources=suggestion.refs.map(i=>'['+i+'] '+doc.review.samples[i-1].text);
      field('result').textContent=[suggestion.overview,suggestion.question,...suggestion.steps.map((s,i)=>i+1+'. '+s),
        '\n参考观察',...sources].join('\n');
      field('suggestion').hidden=false;
      message.textContent='';
    }catch{if(doc===current)message.textContent='无法连接服务，当前草稿已保留。';}
    finally{if(doc===current)field('preview').disabled=false;}
  };
  field('dismiss').onclick=()=>{suggestion=null;field('suggestion').hidden=true;};
  field('adopt').onclick=()=>{
    fill(suggestion,'AI 复盘草稿');
    field('dismiss').onclick();
    container.oninput();
  };
  async function save(place){
    const doc=current;
    const steps=field('steps').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const data={started:doc.started,digest:doc.review.digest,version:doc.savedReview?.version ?? null,
      note:field('note').value,overview:field('overview').value,question:field('question').value,steps};
    field('plan').disabled=field('save').disabled=true;
    feedback.textContent='正在保存…';
    try{
      const result=await api.memorySave(data);
      if(current!==doc)return;
      if(result.status!=='ok'){
        feedback.textContent={invalid_input:'请填好总结、自测和 1 至 8 步计划，每步最多 240 个字符。',
          changed:'记录已变化，请先复制需要保留的修改，再重新读档。',protected:'为保留外部修改，未覆盖文件。'}[result.status] ||
          '没有保存成功，请检查目录权限。';
        return;
      }
      doc.savedReview=result.savedReview;
      fill(doc.savedReview,'已保存的复盘');
      field('note').value=doc.savedReview.note;
      dirty=false;
      feedback.textContent='已保存到 review-'+doc.started+'.md。';
      message.textContent='';
      if(place){
        try{
          localStorage.setItem(AttentionSession.reviewPlanKey,String(doc.started));
          feedback.textContent+='回到任务卡首页，点「查看复习计划」即可确认开始。';
        }catch{feedback.textContent+='无法放到首页，请检查本机存储。';}
      }
    }catch{if(doc===current)feedback.textContent='未能保存复盘，请检查磁盘和目录权限。';}
    finally{if(doc===current)field('plan').disabled=field('save').disabled=false;}
  }
  field('save').onclick=()=>save(false);
  field('plan').onclick=()=>save(true);
  return {show,hide,dirty:()=>dirty};
})();
