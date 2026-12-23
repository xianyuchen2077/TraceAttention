'use strict';

const StudyReview=(()=>{
  const api=window.traceattentionSettings;
  const field=name=>document.getElementById('review-'+name);
  const container=document.getElementById('review');
  const message=field('message'),feedback=field('save-status');
  const page=document.getElementById('memory-page');
  // Only keep drafts in this window. Serialize calls because the host accepts one review at a time.
  const drafts=new Map();
  let queue=Promise.resolve(),current=null,suggestion=null,dirty=false,editedDraft=false,edit=0;
  function hide(){
    current=suggestion=null;
    dirty=editedDraft=false;
    edit=0;
    container.hidden=true;
    field('evidence').open=false;
    field('retry').disabled=false;
    field('retry').hidden=field('evidence').hidden=field('suggestion').hidden=true;
    message.textContent=feedback.textContent=field('samples').textContent=field('result').textContent='';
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
    field('scope').textContent=review.count+' 条有效摘要 · '+review.topics+' 个页码或主题'+
      (doc.truncated?' · 仅依据最近的观察':'');
    field('repeats').textContent=review.lines.join('\n') || '暂未看到重复内容。';
    fill(savedReview || review,savedReview?'已保存的复盘':'本地复盘草稿');
    field('note').value=savedReview?.note || '';
    field('save').disabled=field('plan').disabled=Boolean(doc.reviewBlocked);
    container.hidden=false;
    if(doc.reviewBlocked){
      feedback.textContent='复盘文件已在外部修改或无法读取。请先移走该文件再重新读档，应用会保留原件。';
    }else if(savedReview){
      if(savedReview.stale)message.textContent='原始记录有变化。保留了上次的复盘，可重新生成后对照。';
      field('retry').textContent='重新生成';
      field('retry').hidden=false;
    }else generate(doc);
  }
  container.oninput=event=>{
    edit++;
    if(event.target!==field('note'))editedDraft=true;
    dirty=true;
    feedback.textContent='修改尚未保存。';
  };
  function applyResult(doc,draft){
    field('samples').textContent=draft.refs.map(i=>'['+i+'] '+doc.review.samples[i-1].text).join('\n');
    field('evidence').hidden=false;
    if(editedDraft || doc.savedReview){
      suggestion=draft;
      field('result').textContent=[draft.overview,draft.question,...draft.steps.map((s,i)=>i+1+'. '+s)].join('\n');
      field('suggestion').hidden=false;
      message.textContent='已保留当前内容。你可以对照新草稿后再决定是否替换。';
    }else{
      fill(draft,'AI 复盘草稿');
      message.textContent='请核对成果与步骤，编辑后可保存到本机。';
    }
  }
  // Do not trap a reader who returns to an offline review without configuring a service.
  const prompted=new Set();
  function settingsFor(doc,force){
    if(!force && (dirty || prompted.has(doc.started)))return;
    prompted.add(doc.started);
    document.getElementById('nav-api')?.click?.();
  }
  function generate(doc,force=false){
    const visible=()=>current===doc && !page.hidden;
    let generated=false;
    field('retry').hidden=field('suggestion').hidden=true;
    suggestion=null;
    field('plan').disabled=field('save').disabled=true;
    message.textContent='正在准备任务复盘…';
    queue=queue.then(async()=>{
      if(!visible())return;
      const config=await api.visionStatus();
      if(!visible())return;
      if(!config.configured){
        message.textContent='尚未配置 API，可手动填写。配置服务后重新打开本轮回顾即可自动生成。';
        settingsFor(doc,force);
        return;
      }
      const key=config.revision+':'+doc.review.digest;
      let draft=force?null:drafts.get(key);
      if(!draft){
        message.textContent='正在用 '+config.model+' 整理本轮收获和下次行动方案…';
        const result=await api.memoryReview({started:doc.started,digest:doc.review.digest,expectedRevision:config.revision});
        if(result.status!=='ok'){
          if(!visible())return;
          if(['auth_error','unconfigured','model_not_found','endpoint_not_found'].includes(result.status))settingsFor(doc,force);
          const reason={changed:'档案有变化，请重新读档。',config_changed:'连接已更改，请核对 API 设置。',
            auth_error:'请在 API 设置中核对密钥。',invalid_response:'模型返回的格式或引用不符合要求。',
            invalid_input:'摘要中可能含有密钥，未发送。',busy:'另一次整理仍在进行。'}[result.status];
          message.textContent=(reason || 'AI 整理失败，请检查连接。')+'当前内容已保留，可手动编辑。';
          return;
        }
        draft=result.draft;
        if(drafts.size>=12)drafts.delete(drafts.keys().next().value);
        drafts.set(key,draft);
      }
      if(visible()){applyResult(doc,draft);generated=true;}
    }).catch(()=>{
      if(visible())message.textContent='暂时无法连接服务，已保留当前内容。';
    }).finally(()=>{
      if(current!==doc)return;
      field('plan').disabled=field('save').disabled=false;
      if(!generated){
        field('retry').textContent='重试';
        field('retry').hidden=false;
      }
    });
  }
  field('retry').onclick=()=>generate(current,true);
  field('dismiss').onclick=()=>{
    suggestion=null;field('suggestion').hidden=true;
    field('retry').textContent='重新生成';field('retry').hidden=false;
    message.textContent='已保留当前内容。';
  };
  field('adopt').onclick=()=>{
    fill(suggestion,'AI 复盘草稿');
    field('dismiss').onclick();
    message.textContent='';
    container.oninput({target:field('overview')});
  };
  async function save(place){
    const doc=current;
    if(!doc || doc.reviewBlocked || field('save').disabled)return;
    const savedEdit=edit;
    const steps=field('steps').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
    const data={started:doc.started,digest:doc.review.digest,version:doc.savedReview?.version ?? null,
      note:field('note').value,overview:field('overview').value,question:field('question').value,steps};
    field('retry').disabled=field('plan').disabled=field('save').disabled=true;
    feedback.textContent='正在保存…';
    try{
      const result=await api.memorySave(data);
      if(current!==doc)return;
      if(result.status!=='ok'){
        feedback.textContent={invalid_input:'请填好本轮概览、成果与收获，以及 1 至 8 步行动方案，每步最多 240 个字符。',
          changed:'记录已变化，请先复制需要保留的修改，再重新读档。',protected:'为保留外部修改，未覆盖文件。'}[result.status] ||
          '没有保存成功，请检查目录权限。';
        return;
      }
      doc.savedReview=result.savedReview;
      if(edit===savedEdit){
        fill(doc.savedReview,'已保存的复盘');
        field('note').value=doc.savedReview.note;
        dirty=editedDraft=false;
      }
      feedback.textContent='已保存到 review-'+doc.started+'.md。'+(dirty?'另有新修改未保存。':'');
      field('retry').textContent='重新生成';
      field('retry').hidden=false;
      message.textContent='';
      if(place){
        try{
          localStorage.setItem(AttentionSession.reviewPlanKey,String(doc.started));
          feedback.textContent+='回到任务卡首页，点「查看行动方案」即可确认开始。';
        }catch{feedback.textContent+='无法放到首页，请检查本机存储。';}
      }
    }catch{if(doc===current)feedback.textContent='未能保存复盘，请检查磁盘和目录权限。';}
    finally{if(doc===current)field('retry').disabled=field('plan').disabled=field('save').disabled=false;}
  }
  field('save').onclick=()=>save(false);
  field('plan').onclick=()=>save(true);
  return {show,hide,dirty:()=>dirty};
})();
