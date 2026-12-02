(() => {
  'use strict';
  const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const button=(label,action,attrs='')=>`<button type="button" data-screen="${action}" ${attrs}>${label}</button>`;
  const time=value=>new Date(value).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const startDate=value=>new Date(value).toLocaleString('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'});
  const relation={related:'与当前小步相关',unrelated:'可能偏离当前小步',uncertain:'关系未确认'};
  const waitForFrame=(video,stream)=>new Promise(resolve=>{
    if(!video.requestVideoFrameCallback){resolve(false);return;}
    const callback=video.requestVideoFrameCallback(()=>{clearTimeout(timeout);resolve(video.srcObject===stream);});
    const timeout=setTimeout(()=>{video.cancelVideoFrameCallback(callback);resolve(false);},1250);
  });

  function grabFrame(track) {
    if(!track||track.readyState!=='live'||track.muted||typeof ImageCapture!=='function')return Promise.resolve(null);
    let capture;
    try{capture=new ImageCapture(track);}catch{return Promise.resolve(null);}
    return new Promise(resolve=>{
      let expired=false;
      const timeout=setTimeout(()=>{expired=true;resolve(null);},1600);
      capture.grabFrame().then(bitmap=>{
        clearTimeout(timeout);
        if(expired)bitmap.close();else resolve(bitmap);
      },()=>{clearTimeout(timeout);resolve(null);});
    });
  }

  function create(api) {
    const video=document.createElement('video');
    video.muted=true;video.playsInline=true;video.className='screen-source-video';video.setAttribute('aria-hidden','true');
    document.body.append(video);
    const canvas=document.createElement('canvas');
    const memory=new Map();
    let settings=null,supported=true,stream=null,epoch=null,active=false,selected='',sources=[],consent=false,listOpen=false;
    let status='默认关闭。',warn='',current='',busy=false,remember=true,preview=null,answer=null,question='',crop=[0,0,1,1],drag=null,cropInvalid=false;
    const widgets=()=>document.querySelectorAll('[data-screen-widget]');
    function refresh(kinds) {
      const stopButton=document.querySelector('#screen-stop-global');
      if(stopButton)stopButton.hidden=!epoch;
      for(const node of widgets()){
        const kind=node.dataset.screenWidget;
        if(kinds&&!kinds.includes(kind))continue;
        node.innerHTML=kind==='settings'?settingsHtml():kind==='controls'?controlsHtml():memoryHtml(memory.get(node.dataset.task));
        if(kind==='controls')paintCrop();
      }
    }
    async function call(operation,input) {
      const result=await api.screen(operation,input);
      if(!result.ok)throw new Error(result.error);
      return result.data;
    }
    async function init() {
      if(!api?.screen)return;
      api.onScreen(({kind,data})=>{
        if(kind==='frame'){void submitFrame(data);return;}
        if(kind==='stop'){
          if(epoch===data.epoch)halt();
          listOpen=false;status=data.reason;
        }else if(kind==='status'){status=data;}
        else if(kind==='notice'){warn=data;}
        else if(kind==='preview'){preview=data;question='';crop=[0,0,1,1];cropInvalid=false;status='已取得预览。';}
        else if(kind==='clear-preview'){preview=null;answer=null;}
        else if(kind==='memory-changed'){
          const ui=memory.get(data.taskId);
          if(ui){clearTimeout(ui.refreshTimer);ui.refreshTimer=setTimeout(()=>loadMemory(data.taskId),90);}
          return;
        }
        refresh(['controls','settings']);
      });
      try{const data=await call('status');settings=data.settings;supported=data.supported;remember=settings.encryptionAvailable&&!settings.sessionOnly;}
      catch{supported=false;}
      refresh(['settings','controls']);
    }
    function halt(){
      const track=stream;
      stream=null;video.srcObject=null;track?.getTracks().forEach(t=>t.stop());
      epoch=null;active=false;current='';preview=answer=null;consent=false;selected='';sources=[];
    }
    async function connect() {
      const token=epoch;
      let incoming;
      try{
        incoming=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});
        if(epoch!==token||!incoming.getVideoTracks().length){incoming.getTracks().forEach(track=>track.stop());return;}
        stream=incoming;video.srcObject=incoming;
        for(const track of incoming.getVideoTracks()){
          track.addEventListener('ended',()=>{if(stream===incoming)void stop('选定窗口已关闭或授权已撤销。');},{once:true});
        }
        await video.play();
        if(!await call('started',{epoch:token}))throw new Error('窗口授权已失效。');
        if(epoch===token){active=true;listOpen=false;refresh(['controls']);}
      }catch{
        incoming?.getTracks().forEach(t=>t.stop());
        if(epoch===token)await stop('未能打开所选窗口，可以重新选择。');
      }
    }
    async function submitFrame(ticket) {
      if(ticket.epoch!==epoch||!stream)return;
      const track=stream;
      let image,capturedAt,bitmap;
      try{
        bitmap=await grabFrame(track.getVideoTracks()[0]);
        const display=bitmap||await waitForFrame(video,track)&&video;
        const width=bitmap?.width||video.videoWidth,height=bitmap?.height||video.videoHeight;
        if(display&&width&&height&&ticket.epoch===epoch&&stream===track){
          const scale=Math.min(1,1280/Math.max(width,height));
          canvas.width=Math.max(1,Math.round(width*scale));
          canvas.height=Math.max(1,Math.round(height*scale));
          canvas.getContext('2d',{alpha:false}).drawImage(display,0,0,canvas.width,canvas.height);
          capturedAt=Date.now();
          image=canvas.toDataURL('image/jpeg',0.76);
        }
      }catch{}finally{bitmap?.close();canvas.width=canvas.height=1;}
      if(ticket.epoch===epoch&&stream===track){
        try{await call('frame',{...ticket,image,capturedAt});}
        catch(error){warn=error.message;refresh(['controls']);}
      }
    }
    async function stop(message='屏幕记录已停止。'){
      halt();listOpen=false;status=message;warn='';refresh(['controls','settings']);
      await call('stop').catch(()=>{warn='暂未收到停止确认，本机视频轨已关闭。';refresh(['controls']);});
      status=message;refresh(['controls']);
    }
    function settingsHtml() {
      if(!supported)return '<h2>屏幕记忆</h2><p class="small">单窗口记录当前支持 Windows。</p>';
      if(!settings)return '<h2>屏幕记忆</h2><p class="small">正在读取本机设置……</p>';
      const intro='<h2>屏幕记忆</h2><p class="small">用于窗口分析、看图求助和过程回顾，使用 DeepSeek。学习中由你单独开启。</p>';
      if(settings.fileManaged)return `${intro}<p class="small">DeepSeek API Key 由本机的 study-api.local.json 管理。修改后重启 StudyPet。</p>${settings.problem?`<p class="small" role="status">${escape(settings.problem)}</p>`:''}`;
      return `${intro}
        <label class="field">DeepSeek API Key<input type="password" maxlength="512" autocomplete="off" id="screen-key" placeholder="${settings.hasKey?'已配置，输入可更换':'粘贴密钥'}"></label>
        <label class="checkline"><input type="checkbox" data-screen-input="remember" ${remember?'checked':''} ${settings.encryptionAvailable?'':'disabled'}> 在本机加密保存密钥</label>
        <p class="small">${settings.sessionOnly?'密钥仅用于本次应用会话。':escape(settings.problem)}</p>
        <div class="actions compact">${button('保存密钥','key-save',busy?'disabled':'')}${settings.hasKey?button('移除密钥','key-remove',busy?'disabled':''):''}</div>
        ${warn?`<p class="small" role="status">${escape(warn)}</p>`:''}`;
    }
    function controlsHtml() {
      if(!supported)return '';
      const disabled=busy?'disabled':'';
      const sourceList=sources.map(src=>`<option value="${escape(src.id)}" ${selected===src.id?'selected':''}>${escape(src.name)}（窗口 ${escape(src.id.split(':')[1])}）</option>`).join('');
      const selection=listOpen?`<div class="screen-options">
        ${epoch?`<p>已选窗口：${escape(current)}。</p>${button('授权并开始记录','start',disabled)}`:`<label class="field">选一个已打开的学习窗口<select data-screen-input="source"><option value="">选择窗口</option>${sourceList}</select></label>
        <label class="checkline"><input type="checkbox" data-screen-input="consent" ${consent?'checked':''}> 我同意将选定窗口的必要截图，以及用于轮次和任务回顾的过程文字发送给 DeepSeek</label>
        <div class="actions compact">${button('确认范围','prepare',disabled)}${button('刷新窗口','sources',disabled)}</div>`}
        ${button('取消','stop')}</div>`:'';
      return `<h2>窗口过程记录</h2><p class="small" role="status">${escape(status)}</p>
        ${active?`<p class="small">已授权 ${escape(current)}</p><div class="actions compact">${button('停止记录','stop')}${button('看图求助','preview',disabled)}</div>`:
          listOpen?'':`<p class="small">仅在所选窗口位于前台时约每 30 秒采样。必要截图、学习目标、小步和用于轮次与任务回顾的过程文字会发给 DeepSeek。过程记录保存在本机。</p>
            ${settings?.hasKey?button('选择要记录的窗口','sources',disabled):`<p class="small">${settings?.fileManaged?'修正 study-api.local.json 中的配置并重启后可开启。':'在「设置 → 屏幕记忆」填写 DeepSeek API Key 后可开启。'}</p>`}`}
        ${selection}${preview?previewHtml():''}${answer?answerHtml():''}${warn?`<p class="small" role="status">${escape(warn)}</p>`:''}`;
    }
    function previewHtml(){
      return `<div class="screen-help"><h3>确认要发送的画面</h3>
        <p class="small">${cropInvalid?'圈选范围太小，请重新圈选或选择使用完整预览。':'在图上拖动圈选区域，也可使用完整预览。'}</p>
        <div class="screen-preview" data-screen-crop><img src="${escape(preview.image)}" alt="选定窗口的求助预览" draggable="false"><div class="screen-crop-outline" aria-hidden="true"></div></div>
        ${button('使用完整预览','crop-reset')}
        <label class="field">我想问什么<textarea data-screen-input="question" maxlength="500" rows="3">${escape(question)}</textarea></label>
        <div class="actions compact">${button(crop.every((v,i)=>v===[0,0,1,1][i])?'发送完整画面并提问':'发送选区并提问','ask',busy||cropInvalid?'disabled':'')}${button('取消预览','cancel-help')}</div></div>`;
    }
    function answerHtml(){
      return `<div class="screen-help"><h3>DeepSeek 回答</h3><p class="reflection-text">${escape(answer.answer)}</p>
        <label class="checkline"><input type="checkbox" data-screen-input="retain" ${answer.retain?'checked':''}> 同时在本机保留这张选区截图</label>
        <div class="actions compact">${button('保存到本轮过程','save-help',busy?'disabled':'')}${button('关闭回答','cancel-help')}</div></div>`;
    }
    function paintCrop() {
      const box=document.querySelector('.screen-crop-outline');
      if(!box)return;
      const [left,top,right,bottom]=crop;
      box.style.left=(left*100)+'%';box.style.top=(top*100)+'%';
      box.style.width=((right-left)*100)+'%';box.style.height=((bottom-top)*100)+'%';
    }
    function displaySummary(summary,rounds){
      const positions=new Map((rounds||[]).flatMap((round,i)=>round.segments.map(segment=>[segment.id,{id:round.roundId,number:i+1}])));
      const citation=id=>{
        const round=positions.get(id);
        return `<a href="#screen-segment-${escape(id)}" data-screen="jump" data-id="${escape(id)}"${round?` data-round="${escape(round.id)}"`:''}>${round?'查看第 '+round.number+' 轮片段':'查看片段'}</a>`;
      };
      return `<div class="screen-recap"><p>${escape(summary.summary)}</p><ul>${summary.lines.map(line=>`<li>${escape(line.text)} ${line.segmentIds.map(citation).join(' ')}</li>`).join('')}</ul></div>`;
    }
    function segmentHtml(entry,ui){
      const {id,startAt,endAt,source,status:sampleStatus,type}=entry;
      const label=source==='user'?'我的更正':type==='gap'?'采样空档':type==='action'?'我的操作':type==='help'?'看图求助':
        sampleStatus==='unknown'||sampleStatus==='unavailable'?'画面尚未判断':'画面观察';
      const editing=ui.edit?.id===id;
      return `<li id="screen-segment-${escape(id)}" class="screen-segment" tabindex="-1">
        <div class="small">${time(startAt)}${endAt>startAt?' – '+time(endAt):''} · ${label}${entry.sampleCount?' · '+entry.sampleCount+' 次采样':''}</div>
        <p class="reflection-text">${escape(entry.text)}</p>
        ${entry.relation&&(source==='user'||source==='vision')?`<p class="small">${source==='user'?'我的判断':'模型判断'} · ${relation[entry.relation]||''}${entry.observation?.reason&&source!=='user'?' · '+escape(entry.observation.reason):''}</p>`:''}
        ${editing?`<label class="field">我的更正<textarea data-screen-input="correction" maxlength="1600" rows="3">${escape(ui.edit.text)}</textarea></label>
        <label class="field">与这一步的关系<select data-screen-input="relation"><option value="">沿用原判断</option>${Object.entries(relation).map(([value,label])=>`<option value="${value}" ${value===ui.edit.relation?'selected':''}>${label}</option>`).join('')}</select></label>
        <div class="actions compact">${button('保存更正','correct')}${button('取消','cancel-edit')}</div>`:`<div class="actions compact">
          ${button('更正','edit',`data-id="${escape(id)}"`)}
          ${ui.deleting===id?button('确认删除','remove',`data-id="${escape(id)}"`)+button('保留','cancel-delete'):button('删除','delete',`data-id="${escape(id)}"`)}
          ${entry.evidence?button('查看保留的截图','evidence',`data-id="${escape(id)}"`):''}</div>`}
        ${ui.evidence?.id===id?`<img class="screen-evidence" src="${escape(ui.evidence.image)}" alt="你保留的求助截图">`:''}</li>`;
    }
    function selection(ui){return ui.rounds?.find(round=>round.roundId===ui.roundId)||ui.rounds?.at(-1);}
    function taskOverview(ui){
      return `<ol class="screen-rounds">${ui.rounds.map((round,i)=>`<li><strong>第 ${i+1} 轮 · ${startDate(round.startedAt)}</strong>
        <p class="small">${round.summary?escape(round.summary.summary):'已保存 '+round.segments.length+' 段过程。'}</p>
        ${button('查看这轮过程','round-jump',`data-id="${escape(round.roundId)}"`)}</li>`).join('')}</ol>`;
    }
    function taskSummaryHtml(ui){
      if(ui.taskSummary)return displaySummary(ui.taskSummary,ui.rounds);
      if(ui.taskSummaryStatus==='running'||ui.busy==='task-summary')return '<p class="small" role="status">正在汇总已记录轮次……</p>';
      if(ui.taskSummaryStatus==='empty')return '<p class="small">这项任务还没有可用于回顾的过程片段。</p>';
      if(ui.taskSummaryStatus==='unavailable')return '<p class="small">暂时无法生成回顾。可在设置中检查 DeepSeek 连接。</p>';
      if(ui.taskSummaryStatus==='failed')return `<p class="small" role="status">${escape(ui.taskSummaryError)}</p>${button('重试任务回顾','task-summary',ui.busy?'disabled':'')}`;
      if(ui.taskSummaryStatus==='pending')return button('生成任务回顾','task-summary',ui.busy?'disabled':'');
      return '<p class="small" role="status">正在读取任务回顾……</p>';
    }
    function memoryHtml(ui){
      if(!ui)return '';
      const {rounds}=ui;
      const detail=ui.error?`<p class="small" role="status">${escape(ui.error)}</p>`:'';
      if(!rounds)return `<h2>本轮过程</h2>${detail||'<p class="small">正在读取本机过程……</p>'}${ui.error?button('重新读取','memory-reload'):''}`;
      if(!rounds.length)return '<h2>本轮过程</h2><p class="small">这项任务还没有保存的窗口过程。</p>';
      const selected=selection(ui);
      const names={running:'进行中',paused:'已暂停',ended:'已结束'};
      return `<h2>本轮过程</h2><label class="field">选择已记录的学习轮次<select data-screen-input="round">${rounds.map((r,i)=>`<option value="${escape(r.roundId)}" ${selected===r?'selected':''}>第 ${i+1} 轮 · ${startDate(r.startedAt)} · ${names[r.status]||''}</option>`).join('')}</select></label>
        <p class="small">记忆覆盖实际采样点，也包含本轮应用操作。采样点之间可能有未观察到的活动。</p>
        ${detail}
        ${selected.status==='ended'?`<h3>本轮回顾</h3>${selected.summary?displaySummary(selected.summary):button(ui.busy?'正在生成……':'生成或重试本轮回顾','summary',ui.busy?'disabled':'')}`:''}
        ${ui.completed?`<h3>AI 任务回顾</h3>${taskSummaryHtml(ui)}${taskOverview(ui)}`:''}
        <ol class="screen-timeline">${selected.segments.map(entry=>segmentHtml(entry,ui)).join('')}</ol>`;
    }
    async function loadMemory(taskId){
      const ui=memory.get(taskId);
      if(!ui)return;
      const version=ui.load=(ui.load||0)+1;
      try{
        const data=await call('taskReview',{taskId});
        if(ui.load!==version)return;
        Object.assign(ui,data,{error:''});
      }catch(error){
        if(ui.load===version){ui.error=error.message;ui.taskSummary=null;ui.taskSummaryStatus='';}
      }
      refresh(['memory']);
    }
    function memoryView(task){
      if(!task)return '';
      const ui=memory.get(task.id)||{taskId:task.id};
      const completed=task.status==='completed';
      if(!memory.has(task.id)||ui.completed!==completed||ui.title!==task.title){
        memory.set(task.id,ui);
        ui.completed=completed;ui.title=task.title;
        ui.taskSummary=null;ui.taskSummaryStatus='';
        queueMicrotask(()=>loadMemory(task.id));
      }
      return `<section class="card screen-card" data-screen-widget="memory" data-task="${escape(task.id)}">${memoryHtml(ui)}</section>`;
    }
    function taskFrom(node){return memory.get(node.closest('[data-task]')?.dataset.task);}
    function onInput(event) {
      const node=event.target;
      const key=node.dataset.screenInput;
      if(!key)return;
      if(key==='source')selected=node.value;
      else if(key==='consent')consent=node.checked;
      else if(key==='remember')remember=node.checked;
      else if(key==='question')question=node.value;
      else if(key==='retain'&&answer)answer.retain=node.checked;
      else{
        const ui=taskFrom(node);
        if(!ui)return;
        if(key==='round'&&ui.roundId!==node.value){ui.roundId=node.value;ui.edit=ui.evidence=ui.deleting=null;refresh(['memory']);}
        else if(ui.edit&&key==='correction')ui.edit.text=node.value;
        else if(ui.edit&&key==='relation')ui.edit.relation=node.value;
      }
    }
    async function memoryAction(action,node,ui) {
      const row=selection(ui),id=node.dataset.id;
      if(action==='jump'){
        const round=node.dataset.round?ui.rounds.find(r=>r.roundId===node.dataset.round):
          row?.segments.some(v=>v.id===id)?row:ui.rounds.find(r=>r.segments.some(v=>v.id===id));
        if(!round)return;
        ui.roundId=round.roundId;ui.edit=ui.evidence=ui.deleting=null;
        refresh(['memory']);
        const target=document.getElementById('screen-segment-'+id);
        target?.scrollIntoView({block:'center'});target?.focus({preventScroll:true});return;
      }
      if(action==='memory-reload'){await loadMemory(ui.taskId);return;}
      if(action==='round-jump'){
        ui.roundId=id;ui.edit=ui.evidence=ui.deleting=null;
        refresh(['memory']);
        document.querySelector('.screen-timeline')?.scrollIntoView({block:'start'});
        return;
      }
      if(ui.busy||!row)return;
      if(action==='edit'){
        const segment=row.segments.find(s=>s.id===id);
        if(segment)ui.edit={id,text:segment.text,relation:segment.relation||''};
      }else if(action==='delete')ui.deleting=id;
      else if(action==='cancel-delete')ui.deleting=null;
      else if(action==='cancel-edit')ui.edit=null;
      else{
        ui.busy=action;ui.error='';refresh(['memory']);
        try{
          const input={roundId:row.roundId,segmentId:id};
          if(action==='summary'){await call('summary',input);await loadMemory(ui.taskId);}
          if(action==='task-summary'){await call('taskSummary',{taskId:ui.taskId});await loadMemory(ui.taskId);}
          if(action==='correct'){
            if(!ui.edit?.text.trim())throw new Error('请填写更正文字。');
            await call('correct',{roundId:row.roundId,segmentId:ui.edit.id,text:ui.edit.text,relation:ui.edit.relation||undefined});
            ui.edit=null;await loadMemory(ui.taskId);
          }
          if(action==='remove'){await call('remove',input);ui.deleting=ui.evidence=null;await loadMemory(ui.taskId);}
          if(action==='evidence')ui.evidence={id,image:await call('evidence',input)};
        }catch(error){ui.error=error.message;}
        finally{ui.busy=false;}
      }
      refresh(['memory']);
    }
    async function controlsAction(action) {
      if(action==='stop'){await stop();return;}
      if(action==='cancel-help'){await call('clearPreview');return;}
      if(action==='crop-reset'){crop=[0,0,1,1];cropInvalid=false;refresh(['controls']);return;}
      if(busy)return;
      if(action==='start'){
        if(!epoch)return;
        busy=true;
        const work=connect();
        refresh(['controls']);
        try{await work;}finally{busy=false;refresh(['controls']);}
        return;
      }
      const credentials=document.querySelector('#screen-key')?.value;
      busy=true;warn='';
      refresh(['controls','settings']);
      try{
        if(action==='key-save'||action==='key-remove'){
          settings=await call('settings',{apiKey:credentials,remember,forgetKey:action==='key-remove'});
          warn=action==='key-remove'?'密钥已移除。':'密钥已保存。';
          for(const taskId of memory.keys())void loadMemory(taskId);
        }else if(action==='sources'){
          sources=await call('sources');listOpen=true;
          if(!sources.length)warn='请先打开一个学习窗口，再刷新列表。';
        }else if(action==='prepare'){
          if(!selected)throw new Error('请先选择窗口。');
          const choice=sources.find(s=>s.id===selected);
          const grant=await call('prepare',{id:selected,consent});
          epoch=grant.epoch;current=choice?.name||'选定窗口';
          status='范围已确认，请点击授权。';
        }else if(action==='preview'){await call('preview');}
        else if(action==='ask'&&preview&&!cropInvalid){answer=await call('ask',{id:preview.id,question,crop});}
        else if(action==='save-help'&&answer){
          await call('saveHelp',{id:answer.id,retainEvidence:answer.retain===true});
          answer=null;warn='已保存到本轮过程。';
        }
      }catch(error){warn=error.message;}
      finally{busy=false;refresh(['controls','settings']);}
    }
    document.addEventListener('click',event=>{
      const node=event.target.closest('[data-screen]');
      if(!node||node.disabled)return;
      event.preventDefault();
      const ui=taskFrom(node);
      const work=ui?memoryAction(node.dataset.screen,node,ui):controlsAction(node.dataset.screen);
      work.catch(error=>{warn=error.message;refresh(['controls','settings']);});
    });
    document.addEventListener('input',onInput);
    document.addEventListener('change',onInput);
    function point(event,box) {
      const rect=box.getBoundingClientRect(),limit=n=>Math.min(1,Math.max(0,n));
      return [limit((event.clientX-rect.left)/rect.width),limit((event.clientY-rect.top)/rect.height)];
    }
    document.addEventListener('pointerdown',event=>{
      const box=event.target.closest('[data-screen-crop]');
      if(!box||!preview)return;
      drag={box,start:point(event,box),id:event.pointerId};
      box.setPointerCapture(event.pointerId);
    });
    function drawSelection(event) {
      if(!drag||event.pointerId!==drag.id)return;
      const [x,y]=point(event,drag.box),[startX,startY]=drag.start;
      crop=[Math.min(x,startX),Math.min(y,startY),Math.max(x,startX),Math.max(y,startY)];
      paintCrop();
    }
    document.addEventListener('pointermove',drawSelection);
    document.addEventListener('pointerup',event=>{
      if(!drag||event.pointerId!==drag.id)return;
      drawSelection(event);drag=null;
      cropInvalid=crop[2]-crop[0]<0.02||crop[3]-crop[1]<0.02;
      refresh(['controls']);
    });
    document.addEventListener('pointercancel',()=>{if(drag){drag=null;cropInvalid=true;refresh(['controls']);}});
    window.addEventListener('pagehide',halt);
    return {init,settingsView:()=>`<section class="card screen-card" data-screen-widget="settings">${settingsHtml()}</section>`,
      controlsView:()=>`<section class="card screen-card" data-screen-widget="controls">${controlsHtml()}</section>`,memoryView,loadMemory,paintCrop};
  }
  window.StudyPetScreen={create};
})();
