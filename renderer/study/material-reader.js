'use strict';
const label=document.getElementById('material-name');
const status=document.getElementById('status');
const article=document.getElementById('material');
window.studyMaterialReader.get().then(document=>{
  if(!document)throw new Error();
  label.textContent=document.name;
  article.innerHTML=window.StudyPetMarkdown.renderMarkdown(document.text);
  if(document.text.trim())status.hidden=true;
  else status.textContent='这份资料没有文字。';
}).catch(()=>{status.textContent='暂时打不开这份资料。请从「学习资料」重新打开。';});
