'use strict';

(() => {
  const bridge=window.traceattention;
  const select=document.getElementById('panel-scale');
  if(!bridge?.scalePanel){select.hidden=true;return;}
  const key='traceattention.panelScale';
  let preferred='100';
  function apply(scale){
    document.body.style.setProperty('--panel-scale',String(scale));
    select.title=scale*100<Number(select.value) ?
      '受屏幕大小限制，实际缩放 '+Math.round(scale*100)+'%' : '等比例缩放注意力面板';
  }
  bridge.onPanelScaleChanged(apply);
  async function resize(value){
    select.disabled=true;
    try{
      const scale=await bridge.scalePanel(Number(value));
      if(!scale)throw Error('Unsupported panel scale');
      apply(scale);
      preferred=value;
      try{localStorage.setItem(key,value);}catch{}
    }catch{
      select.value=preferred;
      select.title='未能调整面板大小，请重试';
    }finally{select.disabled=false;}
  }
  select.addEventListener('change',()=>void resize(select.value));
  let saved;
  try{saved=localStorage.getItem(key);}catch{}
  if(saved && Array.from(select.options).some(option=>option.value===saved)){
    select.value=saved;
    void resize(saved);
  }
})();
