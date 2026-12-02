'use strict';
const fs = require('node:fs/promises');
const {MODELS} = require('./ai-settings.cjs');

const LOCAL_AI_FILE = 'study-api.local.json';
const DEFAULT_MODEL = 'deepseek-flash';
const INVALID_CONFIG = '请检查 study-api.local.json 的 JSON 格式、密钥和模型名称，然后重启 StudyPet。';

async function readLocalAIConfig(filename, read = fs.readFile) {
  let contents;
  try {
    contents = await read(filename, 'utf8');
  } catch(error) {
    return error.code === 'ENOENT' ? null : {problem:INVALID_CONFIG};
  }
  try {
    if (contents.length > 8192) throw new Error();
    const input = JSON.parse(contents.replace(/^\uFEFF/, ''));
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    const rawKey = input.apiKey === undefined ? '' : input.apiKey;
    const textModel = input.textModel === undefined ? DEFAULT_MODEL : input.textModel;
    if (typeof rawKey !== 'string' || !MODELS.includes(textModel)) throw new Error();
    const apiKey = rawKey.trim();
    if (apiKey && !/^[!-~]{1,512}$/.test(apiKey)) throw new Error();
    return apiKey ? {apiKey,textModel} : null;
  } catch {
    return {problem:INVALID_CONFIG};
  }
}

function withLocalAISettings(base, localConfig, {vision=false}={}) {
  if (!localConfig) return base;
  const {apiKey='',textModel=DEFAULT_MODEL,problem=''} = localConfig;
  const mode = apiKey ? 'deepseek' : 'local';
  const model = vision ? DEFAULT_MODEL : textModel;
  const publicState = () => ({
    ...base.publicState(), mode, model, hasKey:!!apiKey, sessionOnly:false, fileManaged:true, problem
  });
  return {
    init:async()=>{await base.init();return publicState();},
    save:async()=>{throw Object.assign(new Error('请编辑 study-api.local.json 并重启 StudyPet。'),{code:'AI_SETTINGS'});},
    publicState,
    credentials:()=>({mode,model,apiKey})
  };
}

module.exports = {LOCAL_AI_FILE,readLocalAIConfig,withLocalAISettings};
