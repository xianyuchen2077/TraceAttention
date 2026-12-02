const MAX_CANVAS_PIXELS=12_000_000;
const MAX_CANVAS_EDGE=6144;
const MAX_DISPLAY_EDGE=8192;

const name=document.querySelector('#material-name');
const previous=document.querySelector('#previous-page');
const next=document.querySelector('#next-page');
const pageInput=document.querySelector('#page-number');
const pageCount=document.querySelector('#page-count');
const zoom=document.querySelector('#pdf-zoom');
const status=document.querySelector('#pdf-status');
const viewport=document.querySelector('#pdf-viewport');
const sheet=document.querySelector('#pdf-sheet');

let pdf,currentPage=1,renderTask,renderRevision=0,resizeTimer;

function setStatus(message,error=false) {
  status.textContent=message;
  status.hidden=!message;
  status.toggleAttribute('data-error',error);
}

async function renderPage(target,{resetScroll=true}={}) {
  if(!pdf||!Number.isInteger(target))return;
  currentPage=Math.min(pdf.numPages,Math.max(1,target));
  const pageNumber=currentPage;
  const revision=++renderRevision;
  renderTask?.cancel();
  renderTask=null;
  pageInput.value=String(pageNumber);
  previous.disabled=pageNumber===1;
  next.disabled=pageNumber===pdf.numPages;
  setStatus(`正在绘制第 ${pageNumber} 页……`);
  try {
    const page=await pdf.getPage(pageNumber);
    if(revision!==renderRevision)return;
    const original=page.getViewport({scale:1});
    const contentWidth=Math.max(1,viewport.clientWidth-24);
    const zoomFactor=zoom.value==='fit'?contentWidth/original.width:Number(zoom.value);
    const displayScale=Math.min(zoomFactor,MAX_DISPLAY_EDGE/Math.max(original.width,original.height));
    const display=page.getViewport({scale:displayScale});
    const rasterScale=Math.min(
      window.devicePixelRatio||1,
      MAX_CANVAS_EDGE/Math.max(display.width,display.height),
      Math.sqrt(MAX_CANVAS_PIXELS/(display.width*display.height))
    );
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.floor(display.width*rasterScale));
    canvas.height=Math.max(1,Math.floor(display.height*rasterScale));
    canvas.style.width=`${display.width}px`;
    canvas.style.height=`${display.height}px`;
    canvas.dataset.page=String(pageNumber);
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label',`第 ${pageNumber} 页，共 ${pdf.numPages} 页`);
    renderTask=page.render({
      canvasContext:canvas.getContext('2d'),
      viewport:display,
      transform:[rasterScale,0,0,rasterScale,0,0]
    });
    await renderTask.promise;
    if(revision!==renderRevision)return;
    sheet.replaceChildren(canvas);
    if(resetScroll)viewport.scrollTo(0,0);
    setStatus('');
  } catch {
    if(revision!==renderRevision)return;
    sheet.replaceChildren();
    setStatus(`第 ${pageNumber} 页暂时无法显示，可以试试其他页面或重新打开资料。`,true);
  } finally {
    if(revision===renderRevision)renderTask=null;
  }
}

previous.addEventListener('click',()=>void renderPage(currentPage-1));
next.addEventListener('click',()=>void renderPage(currentPage+1));
document.querySelector('#pdf-pagination').addEventListener('submit',event=>{
  event.preventDefault();
  void renderPage(pageInput.valueAsNumber);
});
zoom.addEventListener('change',()=>void renderPage(currentPage));
document.addEventListener('keydown',event=>{
  if(!pdf||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.target.closest?.('input,select,button'))return;
  if(event.key==='PageUp'&&viewport.scrollTop>1)return;
  if(event.key==='PageDown'&&viewport.scrollTop+viewport.clientHeight<viewport.scrollHeight-1)return;
  if((event.key==='ArrowLeft'||event.key==='ArrowRight')&&viewport.scrollWidth>viewport.clientWidth)return;
  const delta={ArrowLeft:-1,PageUp:-1,ArrowRight:1,PageDown:1}[event.key];
  if(!delta)return;
  event.preventDefault();
  const target=currentPage+delta;
  if(target>=1&&target<=pdf.numPages)void renderPage(target);
});
window.addEventListener('resize',()=>{
  if(zoom.value!=='fit'||!pdf)return;
  clearTimeout(resizeTimer);
  resizeTimer=setTimeout(()=>void renderPage(currentPage,{resetScroll:false}),100);
});

async function initialize() {
  let worker;
  try {
    const material=await window.studyMaterialReader.get();
    if(!material?.name)throw new Error('missing material metadata');
    name.textContent=material.name;
    name.title=material.name;
    const pdfjsRoot=new URL('../pdfjs/',import.meta.url);
    const pdfjs=await import(new URL('pdf.mjs',pdfjsRoot).href);
    worker=new Worker(new URL('pdf.worker.mjs',pdfjsRoot),{type:'module'});
    const workerFailure=new Promise((_,reject)=>worker.addEventListener('error',reject,{once:true}));
    pdfjs.GlobalWorkerOptions.workerPort=worker;
    const loading=pdfjs.getDocument({
      url:new URL('../document',import.meta.url).href,
      cMapUrl:new URL('cmaps/',pdfjsRoot).href,
      cMapPacked:true,
      standardFontDataUrl:new URL('standard_fonts/',pdfjsRoot).href,
      isEvalSupported:false,
      enableXfa:false
    });
    pdf=await Promise.race([loading.promise,workerFailure]);
    pageCount.textContent=`共 ${pdf.numPages} 页`;
    pageInput.max=String(pdf.numPages);
    for(const control of [pageInput,document.querySelector('#jump-page'),zoom])control.disabled=false;
    await renderPage(1);
  } catch {
    worker?.terminate();
    setStatus('无法读取这份 PDF。请检查文件是否损坏或需要密码，再重新导入。',true);
  }
}

void initialize();
