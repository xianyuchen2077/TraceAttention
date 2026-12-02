'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {MaterialError}=require('./material-library.cjs');
const {createReadStream}=require('node:fs');
const {Readable}=require('node:stream');
const MATERIAL_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTENSIONS=['doc','docx','ppt','pptx','pdf','md','markdown'];
const READER_SCHEME='study-reader';
const READER_ORIGIN=READER_SCHEME+'://local';
const FILE_TYPE={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.mjs':'text/javascript; charset=utf-8','.js':'text/javascript; charset=utf-8','.pdf':'application/pdf'};
const MARKDOWN_FILES=new Set(['material-reader.html','material-reader.css','material-reader.js','material-markdown.js']);
const PDF_FILES=new Set(['material-pdf.html','material-pdf.css','material-pdf.mjs']);
const PDF_ASSETS=/^\/pdfjs\/(?:pdf(?:\.worker)?\.mjs|cmaps\/[\w.-]+\.bcmap|standard_fonts\/[\w.-]+\.(?:pfb|ttf))$/;
class ReaderError extends Error {
  constructor(code,message){super(message);this.code=code;}
}

function registerMaterialScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{scheme:READER_SCHEME,
    privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
}
function readerRequestPath(url,pdf) {
  try {
    const target=new URL(url);
    if(target.protocol!==READER_SCHEME+':'||target.host!=='local'||target.username||target.password||target.search)return null;
    if(target.pathname==='/document')return pdf?target.pathname:null;
    if(pdf&&PDF_ASSETS.test(target.pathname))return target.pathname;
    const filename=target.pathname.slice('/app/'.length);
    return target.pathname.startsWith('/app/')&&(pdf?PDF_FILES:MARKDOWN_FILES).has(filename)?target.pathname:null;
  }catch{return null;}
}
function allowReaderRequest(url,view) {
  return !!view&&!!readerRequestPath(url,view.pdf);
}
function fileResponse(filename,request,document) {
  const contentType=FILE_TYPE[path.extname(filename)]||'application/octet-stream';
  const base={'Content-Type':contentType,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
  return fs.stat(filename).then(stat=>{
    if(!stat.isFile())return new Response(null,{status:404});
    const size=stat.size,head=request.method==='HEAD';
    let start=0,end=size-1,status=200;
    const range=request.headers.get('range');
    if(document&&range){
      const parts=/^bytes=(\d+)-(\d*)$/.exec(range);
      if(!parts)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
      start=Number(parts[1]);
      end=parts[2]?Math.min(end,Number(parts[2])):end;
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end)
        return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+size}});
      status=206;
      base['Content-Range']='bytes '+start+'-'+end+'/'+size;
    }
    if(document)base['Accept-Ranges']='bytes';
    base['Content-Length']=String(end-start+1);
    const body=head||!size?null:Readable.toWeb(createReadStream(filename,{start,end}));
    return new Response(body,{status,headers:base});
  },()=>new Response(null,{status:404}));
}

function sameTopFrame(event,win) {
  return !!win&&!win.isDestroyed()&&event.sender===win.webContents&&event.senderFrame===win.webContents.mainFrame;
}
function metadata({id,name,format,kind,addedAt}) {return {id,name,format,kind,addedAt};}

function bindMaterialIPC({ipcMain,dialog,getPanel,library,openReader,attach}) {
  let importing=false;
  const methods={
    list:async()=> (await library.list()).map(metadata),
    import:async(_args,panel)=>{
      if(importing)throw new ReaderError('IMPORT_BUSY','上一次导入还在处理，请稍等。');
      importing=true;
      try{
        const result=await dialog.showOpenDialog(panel,{
          title:'导入学习资料',buttonLabel:'导入',
          properties:['openFile'],filters:[{name:'学习资料',extensions:EXTENSIONS}]
        });
        const filename=result.filePaths?.[0];
        return result.canceled||!filename?null:metadata(await library.importFile(filename));
      }finally{importing=false;}
    },
    info:async({id})=>metadata(await library.get(id)),
    open:async({id})=>{await openReader(await library.get(id));return true;},
    attach:async({id,taskId})=>{
      const result=await attach(taskId,await library.get(id));
      if(!result.ok)throw new ReaderError('ATTACH_FAILED',result.error||'暂时无法关联资料。');
      return {state:result.state};
    }
  };

  ipcMain.handle('study:material',async(event,operation,options={})=>{
    const panel=getPanel();
    if(!sameTopFrame(event,panel))return {ok:false,code:'SENDER_REJECTED',error:'请从学习面板操作资料。'};
    if(typeof operation!=='string'||!Object.hasOwn(methods,operation)||!options||typeof options!=='object'||Array.isArray(options)||
      (['info','open','attach'].includes(operation)&&(typeof options.id!=='string'||!MATERIAL_ID.test(options.id)))||
      (operation==='attach'&&(typeof options.taskId!=='string'||!options.taskId||options.taskId.length>100)))
      return {ok:false,code:'INVALID_MATERIAL_REQUEST',error:'请选择一份已导入的资料。'};
    try{return {ok:true,data:await methods[operation](options,panel)};}
    catch(error){
      if(error instanceof MaterialError||error instanceof ReaderError)return {ok:false,code:error.code,error:error.message};
      return {ok:false,code:'MATERIAL_ERROR',error:'暂时无法打开或导入这份资料，可以重试。'};
    }
  });
}

function createMaterialReader({BrowserWindow,session,ipcMain,rootDir}) {
  const directory=path.join(rootDir,'renderer','study');
  const vendor=path.join(directory,'vendor','pdfjs');
  const markdownURL=READER_ORIGIN+'/app/material-reader.html';
  const pdfURL=READER_ORIGIN+'/app/material-pdf.html';
  let partition,current,queue=Promise.resolve();
  function readerSession(){
    if(partition)return partition;
    partition=session.fromPartition('studypet-material-reader');
    partition.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
    partition.setPermissionCheckHandler(()=>false);
    partition.webRequest.onBeforeRequest(({url},callback)=>callback({cancel:!allowReaderRequest(url,current)}));
    partition.on('will-download',event=>event.preventDefault());
    partition.protocol.handle(READER_SCHEME,request=>{
      const view=current;
      const resource=view&&readerRequestPath(request.url,view.pdf);
      if(!resource||!['GET','HEAD'].includes(request.method))return new Response(null,{status:404});
      if(resource==='/document')return fileResponse(view.entry.previewPath,request,true);
      const file=resource.startsWith('/pdfjs/')?path.join(vendor,resource.slice('/pdfjs/'.length)):path.join(directory,resource.slice('/app/'.length));
      return fileResponse(file,request,false);
    });
    return partition;
  }
  ipcMain.handle('study:material-reader-data',async event=>{
    const view=current;
    if(!view||!sameTopFrame(event,view.win)||event.senderFrame.url!==view.url)return null;
    if(view.pdf)return {name:view.entry.name,kind:view.entry.kind};
    try{
      const text=await fs.readFile(view.entry.previewPath,'utf8');
      return current===view?{name:view.entry.name,kind:view.entry.kind,text}:null;
    }catch{return null;}
  });

  function open(entry) {
    const work=queue.then(async()=>{
      if(current?.entry.id===entry.id&&!current.win.isDestroyed()){
        if(current.win.isMinimized())current.win.restore();
        current.win.show();current.win.focus();
        return;
      }
      const previous=current;
      if(previous&&!previous.win.isDestroyed())previous.win.destroy();
      const pdf=entry.kind==='pdf';
      const win=new BrowserWindow({
        width:940,height:760,minWidth:420,minHeight:400,show:false,title:'StudyPet · '+entry.name,autoHideMenuBar:true,backgroundColor:'#f8f1e5',
        webPreferences:{session:readerSession(),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,
          preload:path.join(rootDir,'study','material-reader-preload.cjs')}
      });
      const view={entry,win,pdf,url:pdf?pdfURL:markdownURL};
      current=view;
      win.on('closed',()=>{if(current===view)current=null;});
      win.on('page-title-updated',event=>event.preventDefault());
      win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
      win.webContents.on('will-navigate',(event,url)=>{if(url!==view.url)event.preventDefault();});
      try{
        await win.loadURL(view.url);
        win.show();
      }catch{
        if(!win.isDestroyed())win.destroy();
        throw new ReaderError('OPEN_FAILED','阅读窗口未能打开，请检查资料后重试。');
      }
    });
    queue=work.catch(()=>{});
    return work;
  }
  function closeAll(){if(current&&!current.win.isDestroyed())current.win.destroy();}
  return {open,closeAll};
}

module.exports={allowReaderRequest,bindMaterialIPC,createMaterialReader,registerMaterialScheme};
