/* DeepStudy · 多模态生成设置（`lib/loop/multimodal.ts` × `routes.ts`）
   模型列表、默认项、连接测试、密钥不回显；失败不影响其他版块。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  addMultimodalModel, defaultMultimodalModel, emptyMultimodalConfig,
  multimodalView, parseMultimodalConfig, readMultimodalConfig,
  removeMultimodalModel, setDefaultMultimodalModel, updateMultimodalModel,
} from '../../lib/loop/multimodal.ts';
import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';

const T0 = '2026-12-21T04:00:00.000Z';
const T1 = '2026-12-21T05:00:00.000Z';
const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

async function withHome(run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-mm-home-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(home); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

function fakeFetch(status = 200, body = { ok: true }) {
  return async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('模型列表：增删改 + 设默认 + 密钥三态 + 目的标签', () => {
  const empty = emptyMultimodalConfig();
  assert.equal(addMultimodalModel(empty, { baseUrl: 'ftp://x', model: 'a' }).code, 'invalid-multimodal-url');
  assert.equal(addMultimodalModel(empty, { baseUrl: 'https://api.example.com/v1' }).code, 'multimodal-incomplete');
  assert.equal(addMultimodalModel(empty, { baseUrl: 'https://api.example.com/v1', model: 'a b' }).code, 'invalid-multimodal-model');
  assert.equal(addMultimodalModel(empty, { baseUrl: 'https://api.example.com/v1', model: 'a', purpose: 'weird' }).code, 'invalid-multimodal-purpose');

  const added = addMultimodalModel(empty, {
    name: 'Kling v1', provider: 'kling', baseUrl: 'https://api.example.com/v1/',
    model: 'kling-v1', apiKey: 'sk-one', purpose: 'video',
  }, T0);
  assert.equal(added.ok, true);
  const first = added.config.models[0];
  assert.equal(first.baseUrl, 'https://api.example.com/v1');
  assert.equal(first.purpose, 'video');
  assert.equal(added.config.defaultId, first.id);
  assert.equal(defaultMultimodalModel(added.config).id, first.id);
  const view = multimodalView(added.config);
  assert.equal(view.models[0].hasKey, true);
  assert.equal('apiKey' in view.models[0], false);

  const second = addMultimodalModel(added.config, {
    name: 'GPT-Image-1', provider: 'openai', baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-image-1', purpose: 'image',
  }, T1);
  assert.equal(second.config.models.length, 2);
  assert.equal(second.config.defaultId, first.id, '后来的不抢默认');
  const switched = setDefaultMultimodalModel(second.config, second.model.id, T1);
  assert.equal(switched.config.defaultId, second.model.id);

  const renamed = updateMultimodalModel(switched.config, { id: first.id, name: '主模型' }, T1);
  assert.equal(renamed.config.models[0].name, '主模型');
  assert.equal(renamed.config.models[0].apiKey, 'sk-one', '不改密钥时保留');
  const cleared = updateMultimodalModel(renamed.config, { id: first.id, apiKey: '' }, T1);
  assert.equal(cleared.config.models[0].apiKey, '');
  const changedPurpose = updateMultimodalModel(cleared.config, { id: first.id, purpose: 'both' }, T1);
  assert.equal(changedPurpose.config.models[0].purpose, 'both');
  assert.equal(updateMultimodalModel(changedPurpose.config, { id: first.id }).changed, false);

  const removed = removeMultimodalModel(switched.config, switched.config.defaultId, T1);
  assert.equal(removed.config.defaultId, first.id);
  assert.equal(removed.config.models.length, 1);
});

test('配置解析：坏文件当没配置，v1 版未知版号退回空', () => {
  const parsed = parseMultimodalConfig({
    version: 1,
    defaultId: 'missing',
    models: [
      { id: 'm1', name: 'Kling', provider: 'kling', baseUrl: 'https://api.example.com/v1', model: 'kling-v1', apiKey: 'sk-old', purpose: 'video', addedAt: T0, updatedAt: T0 },
    ],
    updatedAt: T0,
  });
  assert.equal(parsed.defaultId, 'm1', '丢失的默认 id 要退回第一条');
  assert.deepEqual(parseMultimodalConfig({ version: 9 }), emptyMultimodalConfig());
  assert.deepEqual(parseMultimodalConfig(null), emptyMultimodalConfig());
});

test('路由：增删改、设默认、测试连接', async () => {
  await withHome(async (home) => {
    const initial = await (await handleLoopRoute('multimodal', post('multimodal', { op: 'get' }), {})).json();
    assert.equal(initial.ok, true);
    assert.deepEqual(initial.data.models, []);
    assert.equal(initial.data.configFile, path.join(home, 'deepstudy', 'multimodal.json'));

    const added = await (await handleLoopRoute('multimodal', post('multimodal', {
      op: 'add', name: 'Kling v1', provider: 'kling', baseUrl: 'https://api.example.com/v1',
      model: 'kling-v1', apiKey: 'sk-test', purpose: 'video',
    }), {})).json();
    assert.equal(added.ok, true);
    assert.equal(added.data.models[0].hasKey, true);
    assert.equal('apiKey' in added.data.models[0], false);
    assert.equal(readMultimodalConfig().models[0].apiKey, 'sk-test');
    console.error('added.data:', JSON.stringify(added.data));
    console.error('modelId:', added.data.modelId, 'models:', JSON.stringify(readMultimodalConfig().models.map(m => ({ id: m.id, baseUrl: m.baseUrl, model: m.model }))));

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch(200);
    try {
      const tested = await (await handleLoopRoute('multimodal', post('multimodal', { op: 'test', id: added.data.modelId }), {})).json();
      if (!tested.ok) console.error('test route response:', JSON.stringify(tested));
      assert.equal(tested.ok, true);
      assert.equal(tested.data.model, 'kling-v1');
    } finally { globalThis.fetch = originalFetch; }

    const removed = await (await handleLoopRoute('multimodal', post('multimodal', { op: 'remove', id: added.data.modelId }), {})).json();
    assert.deepEqual(removed.data.models, []);
    assert.equal(readMultimodalConfig().models.length, 0);
  });
});

test('客户端接线：设置弹窗有模型列表 + purpose pill，字典齐全', async () => {
  const { LOOP_ZH, LOOP_EN } = await import('../../lib/loop/client/locale-strings.js');
  const keys = [
    'settings.multimodal.title', 'settings.multimodal.lead', 'settings.multimodal.on', 'settings.multimodal.off',
    'settings.multimodal.add', 'settings.multimodal.addTitle', 'settings.multimodal.editTitle',
    'settings.multimodal.name', 'settings.multimodal.namePh', 'settings.multimodal.provider', 'settings.multimodal.providerPh',
    'settings.multimodal.baseUrl', 'settings.multimodal.baseUrlPh', 'settings.multimodal.model', 'settings.multimodal.modelPh',
    'settings.multimodal.apiKey', 'settings.multimodal.apiKeyPh', 'settings.multimodal.apiKeySavedPh',
    'settings.multimodal.purpose', 'settings.multimodal.purposeImage', 'settings.multimodal.purposeVideo', 'settings.multimodal.purposeBoth',
    'settings.multimodal.defaultBadge', 'settings.multimodal.setDefault', 'settings.multimodal.edit',
    'settings.multimodal.remove', 'settings.multimodal.removeConfirm', 'settings.multimodal.cancel',
    'settings.multimodal.test', 'settings.multimodal.testing', 'settings.multimodal.save', 'settings.multimodal.saving',
    'settings.multimodal.saved', 'settings.multimodal.testOk', 'settings.multimodal.loadFailed',
  ];
  for (const key of keys) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
    assert.equal(/[\u4e00-\u9fa5]/.test(LOOP_EN[key]), false, `英文值不能含中文：${key}`);
  }
  const app = await fs.readFile(new URL('../../lib/loop/client/app.js', import.meta.url), 'utf8');
  assert.match(app, /function MultimodalSettings\(/);
  assert.match(app, /loopCall\('multimodal', \{ op: 'get' \}\)/);
  assert.match(app, /loop-multimodal-pill/);
  assert.match(app, /h\(MultimodalSettings, \{ open \}\)/);
});
