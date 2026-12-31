/* DeepStudy · 嵌入模型与语义检索（`lib/loop/retrieval.ts` × `knowledge.ts` × `routes.ts`）
   ────────────────────────────────────────────────────────────────────────────────
   模型列表住在 DSH home、密钥不回显、请求形状按 OpenAI 兼容约定、缓存只算一次；
   检索失败必须降级成关键词，而不是把整个知识中心拖垮。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  addRetrievalModel, cosineSimilarity, embeddingEndpoint, emptyRetrievalConfig,
  embedCached, embedTexts, fuseRanks, parseRetrievalConfig, rankFavoriteIds,
  readRetrievalConfig, removeRetrievalModel, retrievalTarget, retrievalView,
  setDefaultRetrievalModel, setRetrievalEnabled, testRetrieval, updateRetrievalModel,
} from '../../lib/loop/retrieval.ts';
import { searchKnowledge } from '../../lib/loop/knowledge.ts';
import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';

const T0 = '2026-12-21T04:00:00.000Z';
const T1 = '2026-12-21T05:00:00.000Z';
const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

async function withHome(run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-retrieval-home-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(home); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

async function libraryFixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-retrieval-ws-'));
  const subject = path.join(dir, '.learning', 'subjects', 'algebra');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 线性代数\n');
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), [
    'nodes:',
    '  - id: n1',
    '    title: 矩阵乘法',
    '  - id: n2',
    '    title: 二次型',
  ].join('\n') + '\n');
  await fs.writeFile(path.join(subject, 'lessons', '01-n1.md'), '# 矩阵乘法\n两个内维相同才能相乘，evidence-A。');
  await fs.writeFile(path.join(subject, 'lessons', '02-n2.md'), '# 二次型\n正定判据与合同变换，evidence-B。');
  return dir;
}

/** 一套「文本 → 向量」的假服务：含「矩阵」的文本靠近查询，其余远离。 */
function fakeEmbeddingFetch(seen = []) {
  return async (url, init) => {
    seen.push({ url, init, body: JSON.parse(init.body) });
    const body = JSON.parse(init.body);
    const data = (Array.isArray(body.input) ? body.input : [body.input]).map(text => ({
      embedding: /矩阵|矩阵乘法/.test(text) ? [1, 0, 0] : [0, 1, 0],
    }));
    return new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}

const modelFixture = (overrides = {}) => ({
  id: 'm1', name: 'voyage-4-lite', provider: 'voyage',
  baseUrl: 'https://api.example.com/v1', model: 'text-embedding-3-small',
  apiKey: '', dimensions: 0, addedAt: T0, updatedAt: T0, ...overrides,
});

const enabledConfig = (overrides = {}) => ({
  ...emptyRetrievalConfig(), enabled: true, defaultId: 'm1', models: [modelFixture(overrides)], updatedAt: T0,
});

test('模型列表：添加、设默认、编辑密钥三态、删除回退', () => {
  const empty = emptyRetrievalConfig();
  assert.equal(addRetrievalModel(empty, { baseUrl: 'ftp://x', model: 'a' }).code, 'invalid-retrieval-url');
  assert.equal(addRetrievalModel(empty, { baseUrl: 'https://api.example.com/v1' }).code, 'retrieval-incomplete');
  assert.equal(addRetrievalModel(empty, { baseUrl: 'https://api.example.com/v1', model: 'a b' }).code, 'invalid-retrieval-model');
  assert.equal(addRetrievalModel(empty, { baseUrl: 'https://api.example.com/v1', model: 'a', dimensions: 8 }).code, 'invalid-retrieval-dimensions');
  assert.equal(setRetrievalEnabled(empty, true).code, 'retrieval-empty', '一条模型都没有时不能启用');

  const added = addRetrievalModel(empty, {
    name: 'voyage-4-lite', provider: 'voyage', baseUrl: 'https://api.example.com/v1/',
    model: 'voyage-4-lite', apiKey: 'sk-one', dimensions: 1024,
  }, T0);
  assert.equal(added.ok, true);
  const first = added.config.models[0];
  assert.equal(first.baseUrl, 'https://api.example.com/v1', '末尾斜杠要去掉');
  assert.equal(first.addedAt, T0);
  assert.equal(added.config.defaultId, first.id, '第一条自动成为默认');
  const view = retrievalView(added.config);
  assert.equal(view.models[0].hasKey, true);
  assert.equal('apiKey' in view.models[0], false, '视图里不能出现密钥原文');

  const second = addRetrievalModel(added.config, {
    name: '本地 bge', provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'bge-m3',
  }, T1);
  assert.equal(second.config.models.length, 2);
  assert.equal(second.config.defaultId, first.id, '后来的模型不会抢默认');
  const switched = setDefaultRetrievalModel(second.config, second.model.id, T1);
  assert.equal(switched.config.defaultId, second.model.id);
  assert.equal(retrievalTarget(switched.config), null, '没启用时没有生效中的模型');
  const active = setRetrievalEnabled(switched.config, true, T1);
  assert.equal(retrievalTarget(active.config).id, second.model.id, '检索用的是默认那条');
  assert.equal(setDefaultRetrievalModel(second.config, 'missing').code, 'retrieval-model-missing');

  // 密钥三态：不传 = 保留；空串 = 清除；非空 = 覆盖。
  const renamed = updateRetrievalModel(active.config, { id: first.id, name: '主模型' }, T1);
  assert.equal(renamed.config.models[0].name, '主模型');
  assert.equal(renamed.config.models[0].apiKey, 'sk-one');
  const cleared = updateRetrievalModel(renamed.config, { id: first.id, apiKey: '' }, T1);
  assert.equal(cleared.config.models[0].apiKey, '');
  const replaced = updateRetrievalModel(cleared.config, { id: first.id, apiKey: 'sk-two' }, T1);
  assert.equal(replaced.config.models[0].apiKey, 'sk-two');
  assert.equal(updateRetrievalModel(replaced.config, { id: first.id }).changed, false, '没有实际变化就不算改动');

  // 删掉默认项：默认退到剩下的第一条；删空就自动关掉开关。
  const removed = removeRetrievalModel(replaced.config, replaced.config.defaultId, T1);
  assert.equal(removed.config.defaultId, first.id);
  assert.equal(removed.config.models.length, 1);
  assert.equal(removed.config.enabled, true, '还剩一条模型，开关保持打开');
  const none = removeRetrievalModel(removed.config, first.id, T1);
  assert.deepEqual(none.config.models, []);
  assert.equal(none.config.defaultId, '');
  assert.equal(none.config.enabled, false);
});

test('配置解析：v1 单条配置迁移成一条模型，坏文件当没配置', () => {
  const migrated = parseRetrievalConfig({
    version: 1, enabled: true, baseUrl: 'https://api.example.com/v1',
    model: 'text-embedding-3-small', apiKey: 'sk-old', dimensions: 1024, updatedAt: T0,
  });
  assert.equal(migrated.version, 2);
  assert.equal(migrated.models.length, 1);
  assert.equal(migrated.defaultId, migrated.models[0].id);
  assert.equal(migrated.models[0].name, 'text-embedding-3-small');
  assert.equal(migrated.enabled, true);
  assert.equal(retrievalTarget(migrated).apiKey, 'sk-old');
  assert.deepEqual(parseRetrievalConfig({ version: 9 }), emptyRetrievalConfig());
  assert.deepEqual(parseRetrievalConfig(null), emptyRetrievalConfig());
  // 默认 id 指丢了要退回第一条；「启用着却没有模型」要纠正成关闭。
  const broken = parseRetrievalConfig({ version: 2, enabled: true, defaultId: 'nope', models: [modelFixture()] });
  assert.equal(broken.defaultId, 'm1');
  assert.equal(parseRetrievalConfig({ version: 2, enabled: true, defaultId: '', models: [] }).enabled, false);
});

test('地址：填到 /v1 补 /embeddings，填整条接口地址照用', () => {
  assert.equal(embeddingEndpoint('https://api.openai.com/v1'), 'https://api.openai.com/v1/embeddings');
  assert.equal(embeddingEndpoint('https://api.openai.com/v1/'), 'https://api.openai.com/v1/embeddings');
  assert.equal(embeddingEndpoint('http://127.0.0.1:11434/v1/embeddings'), 'http://127.0.0.1:11434/v1/embeddings');
  assert.equal(embeddingEndpoint(''), '');
});

test('请求：按 OpenAI 兼容形状发 model/input/dimensions，带 Bearer', async () => {
  const seen = [];
  const target = modelFixture({ apiKey: 'sk-test', dimensions: 1024 });
  const vectors = await embedTexts(target, ['甲', '乙'], { fetchImpl: fakeEmbeddingFetch(seen) });
  assert.equal(vectors.length, 2);
  assert.equal(seen[0].url, 'https://api.example.com/v1/embeddings');
  assert.equal(seen[0].init.headers.authorization, 'Bearer sk-test');
  assert.deepEqual(seen[0].body, { model: 'text-embedding-3-small', input: ['甲', '乙'], dimensions: 1024 });
  // 条数不一致、HTTP 失败都要报 embedding-* 而不是静默返回半份结果。
  const short = async () => new Response(JSON.stringify({ data: [{ embedding: [1, 2] }] }), { status: 200 });
  await assert.rejects(() => embedTexts(target, ['甲', '乙'], { fetchImpl: short }), (error) => error.code === 'embedding-shape');
  const denied = async () => new Response(JSON.stringify({ error: { message: 'bad key' } }), { status: 401 });
  await assert.rejects(() => embedTexts(target, ['甲'], { fetchImpl: denied }), (error) => error.code === 'embedding-http');
  const offline = async () => { throw new Error('offline'); };
  await assert.rejects(() => embedTexts(target, ['甲'], { fetchImpl: offline }), (error) => error.code === 'embedding-unreachable');
  assert.deepEqual(await embedTexts(target, []), []);
});

test('缓存：同一条文本第二次不再请求，缓存落在 DSH home', async () => {
  await withHome(async (home) => {
    const seen = [];
    const target = modelFixture();
    const first = await embedCached(target, '/tmp/ws', ['矩阵', '二次型'], { fetchImpl: fakeEmbeddingFetch(seen) });
    assert.equal(seen.length, 1);
    assert.deepEqual(first[0], [1, 0, 0]);
    const second = await embedCached(target, '/tmp/ws', ['矩阵', '二次型'], { fetchImpl: fakeEmbeddingFetch(seen) });
    assert.equal(seen.length, 1, '第二次命中缓存，不该再发请求');
    assert.deepEqual(second, first);
    const cacheDir = path.join(home, 'deepstudy', 'embeddings');
    const files = await fs.readdir(cacheDir);
    assert.equal(files.length, 1);
    // 换一个模型要另起一份缓存，不能拿旧模型的向量冒充。
    await embedCached({ ...target, model: 'other-model' }, '/tmp/ws', ['矩阵'], { fetchImpl: fakeEmbeddingFetch(seen) });
    assert.equal(seen.length, 2);
    assert.equal((await fs.readdir(cacheDir)).length, 2);
  });
});

test('排序：余弦 + 关键词融合，纯噪声不因略相似挤进结果', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1], [1, 0]), 0, '长度不一致按 0 处理');
  const hits = [
    { score: 4, nodeId: 'a' },
    { score: 1, nodeId: 'b' },
    { score: 0, nodeId: 'c' },
    { score: 0, nodeId: 'd' },
  ];
  const scores = new Map([['a', 0.1], ['b', 0.9], ['c', 0.5], ['d', 0.05]]);
  const ranked = fuseRanks(hits, scores, hit => hit.nodeId, { limit: 6 });
  assert.deepEqual(ranked.map(hit => hit.nodeId), ['b', 'a', 'c'], '低向量分但有语义相似的 c 应该留下，d 不该出现');
  assert.ok(ranked[0].fusedScore > ranked[1].fusedScore);
});

test('知识中心：启用向量后走向量融合，向量服务挂了退回关键词并给 warning', async () => {
  const dir = await libraryFixture();
  try {
    await withHome(async () => {
      const hybrid = await searchKnowledge(dir, 'algebra', '矩阵', {
        retrieval: enabledConfig(),
        embed: { fetchImpl: fakeEmbeddingFetch() },
      });
      assert.equal(hybrid.mode, 'hybrid');
      assert.ok(hybrid.hits.length >= 1);
      assert.equal(hybrid.hits[0].nodeId, 'n1');
      assert.equal(typeof hybrid.hits[0].fusedScore, 'number');
      assert.match(hybrid.hits[0].excerpt, /evidence-A/);
      const broken = await searchKnowledge(dir, 'algebra', '矩阵', {
        // 换一个模型名，避开上面那份缓存，才真的会去请求并失败。
        retrieval: enabledConfig({ model: 'broken-model' }),
        embed: { fetchImpl: async () => { throw new Error('offline'); } },
      });
      assert.equal(broken.mode, 'keyword');
      assert.equal(broken.warning, 'vector-failed');
      assert.equal(broken.hits[0].nodeId, 'n1');
      const keywordOnly = await searchKnowledge(dir, 'algebra', '矩阵', { retrieval: emptyRetrievalConfig() });
      assert.equal(keywordOnly.mode, 'keyword');
      assert.equal(keywordOnly.warning, '');
      // 有模型但开关关着：也不该发请求。
      const off = await searchKnowledge(dir, 'algebra', '矩阵', { retrieval: { ...enabledConfig(), enabled: false } });
      assert.equal(off.mode, 'keyword');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('收藏：启用时按语义给排好的 id，没启用就让界面自己过滤', async () => {
  const items = [
    { id: 'f1', kind: 'report', title: '矩阵的秩', excerpt: '关于矩阵的笔记' },
    { id: 'f2', kind: 'report', title: '二次型', excerpt: '正定判据' },
  ];
  const off = await rankFavoriteIds('/tmp/ws', items, '矩阵', emptyRetrievalConfig());
  assert.deepEqual(off, { enabled: false, ids: [] });
  const on = await rankFavoriteIds('/tmp/ws', items, '矩阵', enabledConfig(), { fetchImpl: fakeEmbeddingFetch() });
  assert.equal(on.enabled, true);
  assert.equal(on.ids[0], 'f1');
  const broken = await rankFavoriteIds('/tmp/ws', items, '矩阵', enabledConfig({ model: 'broken-model' }), { fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(broken.warning, 'vector-failed');
});

test('路由：按条增删改、设默认、开关与测试连接', async () => {
  await withHome(async (home) => {
    const initial = await (await handleLoopRoute('retrieval', post('retrieval', { op: 'get' }), {})).json();
    assert.equal(initial.ok, true);
    assert.equal(initial.data.enabled, false);
    assert.deepEqual(initial.data.models, []);
    assert.equal(initial.data.configFile, path.join(home, 'deepstudy', 'retrieval.json'));

    const noModel = await handleLoopRoute('retrieval', post('retrieval', { op: 'enable', enabled: true }), {});
    assert.equal(noModel.status, 400);
    assert.equal((await noModel.json()).error.code, 'retrieval-empty');

    const added = await (await handleLoopRoute('retrieval', post('retrieval', {
      op: 'add', name: 'voyage-4-lite', provider: 'voyage',
      baseUrl: 'https://api.example.com/v1', model: 'text-embedding-3-small', apiKey: 'sk-test',
    }), {})).json();
    assert.equal(added.ok, true);
    assert.equal(added.data.models.length, 1);
    assert.equal(added.data.models[0].hasKey, true);
    assert.equal('apiKey' in added.data.models[0], false);
    assert.equal(added.data.defaultId, added.data.modelId);
    assert.equal(readRetrievalConfig().models[0].apiKey, 'sk-test');
    assert.equal((await fs.readFile(path.join(home, 'deepstudy', 'retrieval.json'), 'utf8')).includes('sk-test'), true);

    const enabled = await (await handleLoopRoute('retrieval', post('retrieval', { op: 'enable', enabled: true }), {})).json();
    assert.equal(enabled.data.enabled, true);

    const kept = await (await handleLoopRoute('retrieval', post('retrieval', {
      op: 'update', id: added.data.modelId, name: '主模型',
    }), {})).json();
    assert.equal(kept.data.models[0].name, '主模型');
    assert.equal(kept.data.models[0].hasKey, true, '不改密钥时保留已存的');

    const original = globalThis.fetch;
    globalThis.fetch = fakeEmbeddingFetch();
    const workspace = await libraryFixture();
    await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace }));
    try {
      // 只给 id 的测试连接：用已存的那条（密钥也沿用）。
      const tested = await (await handleLoopRoute('retrieval', post('retrieval', { op: 'test', id: added.data.modelId }), {})).json();
      assert.equal(tested.ok, true);
      assert.equal(tested.data.model, 'text-embedding-3-small');
      assert.equal(tested.data.dimensions, 3);
      // 收藏搜索：配置好工作区后返回排好的 id（这里没有收藏，形状仍要说清楚已启用）。
      const searched = await (await handleLoopRoute('favorites', post('favorites', { op: 'search', query: '矩阵' }), {})).json();
      assert.equal(searched.ok, true);
      assert.equal(searched.data.enabled, true);
      assert.deepEqual(searched.data.ids, []);
    } finally {
      globalThis.fetch = original;
      await fs.rm(workspace, { recursive: true, force: true });
    }

    const removed = await (await handleLoopRoute('retrieval', post('retrieval', { op: 'remove', id: added.data.modelId }), {})).json();
    assert.deepEqual(removed.data.models, []);
    assert.equal(removed.data.enabled, false, '删空后开关自动关闭');
    assert.equal(readRetrievalConfig().models.length, 0);
  });
});

test('测试连接：返回模型与维度', async () => {
  const result = await testRetrieval(modelFixture(), { fetchImpl: fakeEmbeddingFetch() });
  assert.equal(result.model, 'text-embedding-3-small');
  assert.equal(result.dimensions, 3);
  assert.equal(typeof result.ms, 'number');
});

test('客户端接线：设置弹窗是模型列表，知识中心/收藏读服务端结果，字典中英齐全', async () => {
  const read = file => fs.readFile(new URL(`../../lib/loop/client/${file}`, import.meta.url), 'utf8');
  const app = await read('app.js');
  const knowledge = await read('knowledge.js');
  const favorites = await read('favorites.js');
  const { LOOP_ZH, LOOP_EN } = await import('../../lib/loop/client/locale-strings.js');
  assert.match(app, /function RetrievalSettings\(/);
  assert.match(app, /loopCall\('retrieval', \{ op: 'get' \}\)/);
  assert.match(app, /op: 'add'/);
  assert.match(app, /op: 'update'/);
  assert.match(app, /op: 'remove'/);
  assert.match(app, /op: 'default'/);
  assert.match(app, /op: 'enable'/);
  assert.match(app, /op: 'test'/);
  assert.match(app, /loop-retrieval-row/);
  assert.match(app, /h\(RetrievalSettings, \{ open \}\)/);
  assert.match(knowledge, /result\.mode === 'hybrid'/);
  assert.match(knowledge, /vector-failed/);
  assert.match(favorites, /op: 'search'/);
  assert.match(favorites, /setRanked\(/);
  const keys = [
    'settings.retrieval.title', 'settings.retrieval.lead', 'settings.retrieval.enable',
    'settings.retrieval.empty', 'settings.retrieval.add', 'settings.retrieval.addTitle', 'settings.retrieval.editTitle',
    'settings.retrieval.name', 'settings.retrieval.namePh', 'settings.retrieval.provider', 'settings.retrieval.providerPh',
    'settings.retrieval.baseUrl', 'settings.retrieval.baseUrlPh', 'settings.retrieval.model', 'settings.retrieval.modelPh',
    'settings.retrieval.apiKey', 'settings.retrieval.apiKeyPh', 'settings.retrieval.apiKeySavedPh',
    'settings.retrieval.dimensions', 'settings.retrieval.dimensionsPh',
    'settings.retrieval.defaultBadge', 'settings.retrieval.setDefault', 'settings.retrieval.edit',
    'settings.retrieval.remove', 'settings.retrieval.removeConfirm', 'settings.retrieval.cancel',
    'settings.retrieval.test', 'settings.retrieval.testing', 'settings.retrieval.save', 'settings.retrieval.saving',
    'settings.retrieval.saved', 'settings.retrieval.testOk', 'settings.retrieval.on', 'settings.retrieval.off',
    'settings.retrieval.loadFailed',
    'knowledge.vector', 'knowledge.vectorFailed',
  ];
  for (const key of keys) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
    assert.equal(/[\u4e00-\u9fa5]/.test(LOOP_EN[key]), false, `英文值不能含中文：${key}`);
  }
});
