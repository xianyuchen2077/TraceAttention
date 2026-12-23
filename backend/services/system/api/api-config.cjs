'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

// Only the main process can decrypt this file. Encrypt the recipient and key together.
function createApiConfig(directory,safeStorage,platform=process.platform){
  const file=path.join(directory,'api-config.enc');
  let persistence='empty';
  function available(){
    try{
      return safeStorage?.isEncryptionAvailable() &&
        (platform!=='linux' || ['kwallet','kwallet5','kwallet6','gnome_libsecret'].includes(safeStorage.getSelectedStorageBackend()));
    }catch{return false;}
  }
  function restore(configure){
    if(!fs.existsSync(file))return;
    persistence='unreadable';
    try{
      if(!available() || fs.statSync(file).size>65536)return;
      const data=JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
      if(configure(data).status==='ok')persistence='saved';
    }catch{/* Keep the encrypted file available for recovery or explicit removal. */}
  }
  function save(config){
    const tmp=file+'.'+randomUUID()+'.tmp';
    try{
      if(!available())throw Error('No encryption');
      const encrypted=safeStorage.encryptString(JSON.stringify(config));
      fs.writeFileSync(tmp,encrypted,{mode:0o600,flag:'wx'});
      fs.renameSync(tmp,file);
      persistence='saved';
    }catch{
      try{fs.rmSync(tmp,{force:true});}catch{}
      // Never silently revert to a different recipient on the next launch.
      if(fs.existsSync(file))return false;
      persistence='session';
    }
    return true;
  }
  function clear(){
    try{fs.rmSync(file,{force:true});persistence='empty';return true;}
    catch{return false;}
  }
  return {restore,save,clear,state:()=>persistence};
}
module.exports={createApiConfig};
