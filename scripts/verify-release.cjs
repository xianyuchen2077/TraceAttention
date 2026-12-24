'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const asar = require('@electron/asar');

const archive = process.argv[2];
const {version} = require('../package.json');
assert.equal(require('../package-lock.json').packages[''].version, version);
assert.equal(require('../plugins/traceattention/plugin.json').version, version);
if (process.env.GITHUB_REF_TYPE === 'tag') {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.equal(process.env.GITHUB_REF_NAME, 'v' + version, 'Tag must match the application version');
}

const manifest = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
assert.equal(manifest.version, version, 'Unexpected packaged version');
const required = [
  manifest.main,
  'plugins/traceattention/plugin.json',
  'backend/services/system/api/api-config.cjs',
  'backend/services/system/api/attention-host.cjs',
  'backend/services/focus/api/task-plan.cjs',
  'backend/services/focus/api/screen-vision.cjs',
  'backend/services/focus/api/display-capture.cjs',
  'backend/services/focus/api/screen-memory.cjs',
  'frontend/pages/attention/index.html',
  'frontend/pages/attention/attention.js',
  'frontend/pages/attention/records-settings.js',
  'frontend/pages/attention/review-chart.js',
  'frontend/pages/attention/study-review.js'
];
for (const file of required) {
  const actual = asar.extractFile(archive, path.normalize(file));
  assert(actual.equals(fs.readFileSync(path.join(__dirname, '..', file))), 'Stale package file: ' + file);
}
for (const file of asar.listPackage(archive)) {
  assert.doesNotMatch(file.replaceAll('\\','/'), /\/(?:api-config\.enc|\.env(?:\..*)?|study-ai\.json|study-api\.local\.json|study-memory|research-data|user-data|(?:review|study)-\d+\.md)(?:\/|$)/i);
}
console.log('Verified packaged version %s and %d application files',version,required.length);
