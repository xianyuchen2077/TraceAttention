'use strict';
const fs = require('node:fs');
const path = require('node:path');

const storeFilename = 'yuns-desktop-pet-config.json';

function hasCurrentData(dir) {
  // These are written by the learning host. Chromium can create Preferences,
  // caches and an empty LevelDB before the user imports or saves anything.
  for (const name of [storeFilename, 'study-ai.json']) {
    if (fs.lstatSync(path.join(dir, name), {throwIfNoEntry:false})?.isFile()) return true;
  }
  const db = path.join(dir, 'Local Storage', 'leveldb');
  if (!fs.lstatSync(db, {throwIfNoEntry:false})?.isDirectory()) return false;
  return fs.readdirSync(db, {withFileTypes:true}).some(entry =>
    entry.isFile() && /^\d+\.(?:ldb|sst|log)$/i.test(entry.name) &&
    fs.statSync(path.join(db, entry.name)).size > 0);
}

function learningProfile(appData) {
  const destination = path.join(appData, 'TraceAttention-Learning');
  if (!fs.existsSync(appData) || hasCurrentData(destination)) return destination;

  // Reuse the whole profile, including Chromium storage, safeStorage keys and
  // Electron's process lock. Only inspect the learning host's historic layout.
  const candidates = [];
  for (const entry of fs.readdirSync(appData, {withFileTypes:true})) {
    if (!entry.isDirectory() || !/-OS-Demo$/i.test(entry.name)) continue;
    const dir = path.join(appData, entry.name);
    const file = path.join(dir, storeFilename);
    const stat = fs.lstatSync(file, {throwIfNoEntry:false});
    if (!stat?.isFile()) continue;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw Error('旧学习配置暂时无法读取，请检查文件或用 --study-data-dir 指定其他学习目录。');
    }
    // electron-store interprets dotted keys as nested objects.
    const state = data?.studyDemo?.v1;
    const hasSession = state?.schemaVersion === 1 && Array.isArray(state.tasks) && Array.isArray(state.rounds);
    // Before the first engine save a user may already have imported local material.
    const hasDefaults = data?.themeColor === 'shiba' && Array.isArray(data.apiConfigs) &&
      Array.isArray(data.mcpServers) && typeof data.alwaysOnTop === 'boolean';
    if (hasSession || hasDefaults) candidates.push(dir);
  }
  if (candidates.length > 1) throw Error('发现多个学习资料目录，请用 --study-data-dir 指定要打开的目录。');
  return candidates[0] || destination;
}

module.exports = {learningProfile};
