/* DeepStudy · 知识中心：分词、分块索引、建库与导入（`knowledge*.ts` × `routes.ts` × 客户端）
   ────────────────────────────────────────────────────────────────────────────────
   这一份盯三件事：
   1. 中文查询能命中正文（「进程调度」不再因为整串匹配而 0 条）；
   2. 分块索引落盘后，检索命中的是「哪一段」，摘录从那一段开始；
   3. 建库 / 关联 / 导入 / 重建索引整条路走得通，读不出文字的 PDF 照实跳过。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';
import { searchKnowledge } from '../../lib/loop/knowledge.ts';
import {
  buildKnowledgeIndex, chunkText, keywordScore, knowledgeIndexFile, knowledgeIndexLegacyFile, knowledgeIndexVersionFile,
  queryTerms, readIndexMeta, readKnowledgeIndex, searchKnowledgeIndex,
} from '../../lib/loop/knowledge-index.ts';
import { cancelKnowledgeTask, readKnowledgeTask, startKnowledgeTask } from '../../lib/loop/knowledge-tasks.ts';
import { appendCurriculumNode, importKnowledgeDocuments, saveEngineSettings } from '../../lib/loop/knowledge-bases.ts';
import { extractPdfText } from '../../lib/loop/pdf-text.ts';
import { emptyRetrievalConfig } from '../../lib/loop/retrieval.ts';

const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const TERMINAL_TASK_STATES = ['completed', 'failed', 'cancelled'];

/** 轮询任务直到终态：任务化导入是「先拿 taskId 再异步跑」，测试也要按这个节奏等。 */
async function waitTask(call, taskId) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const data = await (await call({ op: 'task', taskId })).json();
    assert.equal(data.ok, true);
    if (TERMINAL_TASK_STATES.includes(data.data.task.state)) return data.data.task;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('任务没在预期时间内结束');
}

async function startImport(call, libraryId, files) {
  const started = await (await call({ op: 'import', libraryId, files })).json();
  assert.equal(started.ok, true);
  assert.ok(started.data.taskId, '导入请求立刻返回 taskId');
  return waitTask(call, started.data.taskId);
}

async function withWorkspace(dir, run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-kn-home-'));
  await fs.writeFile(path.join(home, 'deepstudy-config.yaml'), JSON.stringify({ workspace: dir }));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(home); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

async function workspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-kn-ws-'));
  const subject = path.join(dir, '.learning', 'subjects', 'os');
  await fs.mkdir(path.join(subject, 'lessons'), { recursive: true });
  await fs.writeFile(path.join(subject, 'subject.yaml'), 'name: 操作系统基础\nslug: os\n');
  await fs.writeFile(path.join(subject, 'curriculum.yaml'), 'nodes:\n  - id: process-intro\n    title: 机器在同时发生什么\n');
  await fs.writeFile(path.join(subject, 'lessons', '0001-process-intro.md'), [
    '# 机器在同时发生什么',
    '',
    '机器只有一颗 CPU、一份内存，几十个进程却都「活着」。',
    '进程是操作系统对正在运行的程序做的抽象。',
  ].join('\n'));
  return dir;
}

test('视频导入不覆盖同名课程或其他视频，同源重复导入只更新自己的节点', async t => {
  const dir = await workspace();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await withWorkspace(dir, async () => {
    const folder = path.join(dir, '.learning', 'subjects', 'os', 'lessons');
    const original = path.join(folder, '0001-process-intro.md');
    const before = await fs.readFile(original, 'utf8');
    const upload = (id, body) => importKnowledgeDocuments(dir, 'os', [{
      name: `deepstudy-video-${id}.md`, data: Buffer.from('# 机器在同时发生什么\n\n' + body).toString('base64'),
    }]).imported[0];
    const a = upload('1111111111111111', '第一讲');
    const b = upload('2222222222222222', '第二讲');
    const updated = upload('1111111111111111', '第一讲和重点');
    assert.equal(await fs.readFile(original, 'utf8'), before);
    assert.notEqual(a.nodeId, b.nodeId);
    assert.equal(a.nodeId, updated.nodeId);
    assert.match(await fs.readFile(path.join(folder, path.basename(a.source)), 'utf8'), /第一讲和重点/);
    assert.match(await fs.readFile(path.join(folder, path.basename(b.source)), 'utf8'), /第二讲/);
    assert.equal((await fs.readdir(folder)).length, 3);
  });
});

test('分词：中文按二元组切，拉丁词按空白切，整串另留一份', () => {
  const terms = queryTerms('进程调度');
  assert.deepEqual(terms, ['进程调度', '进程', '程调', '调度']);
  assert.deepEqual(queryTerms('CPU time'), ['cpu', 'time']);
  // 混排：中文段与拉丁段各自切，标点当分隔符
  assert.deepEqual(queryTerms('进程 1 与 CPU'), ['进程', '1', '与', 'cpu']);
  assert.equal(queryTerms('调度算法', 3).length, 3, 'limit 是硬上限');
  assert.deepEqual(queryTerms('   '), []);
  // 单字查询保留整字（「熵」这种词切不出二元组）
  assert.deepEqual(queryTerms('熵'), ['熵']);
});

test('关键词分：标题命中比正文命中重', () => {
  assert.equal(keywordScore(['进程'], '进程调度', '正文提到进程'), 4);
  assert.equal(keywordScore(['进程'], '别的标题', '正文提到进程'), 1);
  assert.equal(keywordScore(['不存在'], '标题', '正文'), 0);
});

test('切块：按大小切、留重叠、优先落在段落边界', () => {
  const text = ['甲'.repeat(90), '乙'.repeat(90), '丙'.repeat(90)].join('\n\n');
  const chunks = chunkText(text, 120, 20);
  assert.ok(chunks.length >= 3);
  assert.equal(chunks[0].start, 0);
  for (const chunk of chunks) assert.ok(chunk.text.length <= 121, '块不该明显超出 chunkSize');
  assert.ok(chunks[1].start < chunks[0].text.length, '相邻块之间要有重叠');
  assert.equal(chunks[0].text, '甲'.repeat(90), '第一块在段落边界收尾');
  assert.deepEqual(chunkText('   '), []);
});

test('索引检索：块级命中并从那一段给摘录', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async (home) => {
      const head = '这一段只讲内存，没有别的词。'.repeat(24);
      const tail = '进程调度决定了谁先拿到 CPU，时间片用完就换人。';
      const built = await buildKnowledgeIndex({
        workspace: dir, libraryId: 'os', title: '操作系统基础',
        documents: [{ id: 'n1', title: '调度', source: 'os/0002.md', text: `${head}\n\n${tail}` }],
        chunkSize: 200, chunkOverlap: 40,
      });
      assert.equal(built.warning, '');
      assert.equal(built.summary.documents, 1);
      assert.ok(built.summary.chunks >= 2, '长文要切成多块');
      const index = readKnowledgeIndex(dir, 'os');
      assert.ok(index);
      assert.equal(index.model, '', '没有模型时只建关键词索引');
      assert.equal(await fs.stat(knowledgeIndexFile(dir, 'os')).then(() => true), true);
      assert.ok(knowledgeIndexFile(dir, 'os').startsWith(path.join(home, 'deepstudy')), '索引落在 DSH home');
      assert.equal(await fs.stat(knowledgeIndexVersionFile(dir, 'os', 1)).then(() => true), true, '版本文件与发布清单分开存');

      const found = await searchKnowledgeIndex(index, { workspace: dir, query: '进程调度', topK: 5 });
      assert.equal(found.mode, 'keyword');
      assert.ok(found.hits.length >= 1);
      assert.match(found.hits[0].excerpt, /时间片/, '摘录应从命中的那一段开始');
      assert.equal(found.hits[0].nodeId, 'n1');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('整篇兜底：CJK 查询不再因为整串匹配而 0 条', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      // 课件里有「进程」，没有「进程调度」——按旧的整串分词会 0 条。
      const result = await searchKnowledge(dir, 'os', '进程调度', { retrieval: emptyRetrievalConfig() });
      assert.equal(result.mode, 'keyword');
      assert.equal(result.chunked, false, '没建索引时走整篇兜底');
      assert.equal(result.hits.length, 1);
      assert.equal(result.hits[0].nodeId, 'process-intro');
      assert.match(result.hits[0].excerpt, /进程/);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('建库 → 导入 → 检索：整条路由打通，卡片上能看到篇数与块数', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      const call = body => handleLoopRoute('knowledge', post('knowledge', body), {});
      const created = await (await call({ op: 'create', title: '进程与调度', chunkSize: 200, chunkOverlap: 40 })).json();
      assert.equal(created.ok, true);
      const libraryId = created.data.id;
      assert.match(libraryId, /^kb-/);

      const before = await (await call({ op: 'list' })).json();
      const card = before.data.libraries.find(item => item.id === libraryId);
      assert.ok(card, '新建的库立刻出现在卡片里');
      assert.equal(card.documents, 0);
      assert.equal(card.index, null);
      assert.equal(before.data.engines.length, 8, '引擎目录对齐 DeepTutor 的八条');
      assert.equal(before.data.engines.find(item => item.id === 'local-vector').status, 'needs-config');
      assert.equal(before.data.engines.find(item => item.id === 'kiwix').status, 'unavailable');
      assert.equal(before.data.engines.find(item => item.id === 'pageindex-cloud').requiresKey, true);
      assert.equal(before.data.engineSettings.profile, 'hybrid', '默认混合画像');
      assert.equal(before.data.engineSettings.topK, 5);
      assert.equal(before.data.engineSettings.chunkSize, 512);
      assert.ok(before.data.courses.some(course => course.id === 'os'), '关联已有时能选到已有课程');

      const body = '# 进程调度\n\n时间片轮转让每个进程都能拿到 CPU。\n';
      const imported = await startImport(call, libraryId, [
        { name: 'scheduling.md', data: Buffer.from(body).toString('base64') },
      ]);
      assert.equal(imported.state, 'completed');
      assert.equal(imported.imported.length, 1);
      assert.equal(imported.skipped.length, 0);
      assert.equal(imported.indexSummary.documents, 1);
      assert.ok(imported.indexSummary.chunks >= 1);
      assert.ok(imported.indexSummary.version >= 1, '索引带回发布版本号');

      const after = await (await call({ op: 'list' })).json();
      const refreshed = after.data.libraries.find(item => item.id === libraryId);
      assert.equal(refreshed.documents, 1);
      assert.ok(refreshed.chunks >= 1);
      assert.equal(refreshed.index.stale, false);
      assert.ok(refreshed.index.version >= 1, '卡片上能看到索引版本');

      const searched = await (await call({ op: 'search', libraryId, query: '进程调度' })).json();
      assert.equal(searched.data.chunked, true, '建过索引就走块级检索');
      assert.ok(searched.data.hits.length >= 1);
      assert.match(searched.data.hits[0].excerpt, /时间片/);

      // 再导入同一篇：按更新处理，不会长出第二个节点。
      const again = await startImport(call, libraryId, [
        { name: 'scheduling.md', data: Buffer.from(body).toString('base64') },
      ]);
      assert.equal(again.imported.length, 1);
      const settled = await (await call({ op: 'list' })).json();
      assert.equal(settled.data.libraries.find(item => item.id === libraryId).documents, 1);

      // 重建索引：走任务，完成后发布新版本。
      const indexTask = await (await call({ op: 'index', libraryId })).json();
      assert.equal(indexTask.ok, true);
      assert.ok(indexTask.data.taskId);
      const rebuilt = await waitTask(call, indexTask.data.taskId);
      assert.equal(rebuilt.state, 'completed');
      assert.equal(rebuilt.indexSummary.documents, 1);
      assert.ok(rebuilt.indexSummary.version >= 2, '重建发布新版本');

      // 不支持的类型照实跳过，不影响同批其他文件。
      const mixed = await startImport(call, libraryId, [
        { name: 'note.png', data: Buffer.from('x').toString('base64') },
        { name: 'plain.txt', data: Buffer.from('阻塞队列与唤醒机制。').toString('base64') },
      ]);
      assert.deepEqual(mixed.skipped.map(item => item.reason), ['file-type']);
      assert.equal(mixed.imported.length, 1);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('新建的库还没导入文档时，检索回 0 条而不是「库不存在」', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      const call = body => handleLoopRoute('knowledge', post('knowledge', body), {});
      const created = await (await call({ op: 'create', title: '空库' })).json();
      const searched = await (await call({ op: 'search', libraryId: created.data.id, query: '进程' })).json();
      assert.equal(searched.ok, true);
      assert.deepEqual(searched.data.hits, []);
      assert.equal(searched.data.library.title, '空库');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('关联已有：把课程登记成知识库，不动课程内容', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      const call = body => handleLoopRoute('knowledge', post('knowledge', body), {});
      const linked = await (await call({ op: 'link', id: 'os', chunkSize: 300 })).json();
      assert.equal(linked.ok, true);
      assert.equal(linked.data.title, '操作系统基础');
      const list = await (await call({ op: 'list' })).json();
      const card = list.data.libraries.find(item => item.id === 'os');
      assert.equal(card.chunkSize, 300);
      assert.equal(card.documents, 1);
      assert.equal((await fs.readFile(path.join(dir, '.learning', 'subjects', 'os', 'lessons', '0001-process-intro.md'), 'utf8')).includes('进程'), true);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('大纲插入：空文件、行内空表、块列表后还有顶层键', () => {
  assert.equal(appendCurriculumNode('', { id: 'doc-0001', title: '甲' }), 'nodes:\n  - id: doc-0001\n    title: "甲"\n');
  assert.equal(appendCurriculumNode('nodes: []\n', { id: 'doc-0001', title: '甲' }), 'nodes:\n  - id: doc-0001\n    title: "甲"\n');
  const withEdges = appendCurriculumNode('nodes:\n  - id: a\n    title: 甲\nedges: []\n', { id: 'b', title: '乙' });
  assert.match(withEdges, /- id: b\n {4}title: "乙"\n\nedges: \[\]/, '新节点要插在 nodes 块里，不能掉到 edges 后面');
  // 标题里的换行与引号要压平，不能破坏 YAML
  assert.match(appendCurriculumNode('', { id: 'c', title: '第一行\n"第二行"' }), /title: "第一行 \\"第二行\\""/);
});

test('PDF：能抽出写字操作里的文字，读不出就抛 pdf-no-text', () => {
  const minimal = [
    '%PDF-1.4',
    '1 0 obj << /Length 60 >>',
    'stream',
    'BT /F1 12 Tf 72 720 Td (Hello DeepStudy PDF text) Tj ET',
    'endstream',
    'endobj',
    'trailer << /Root 1 0 R >>',
    '%%EOF',
  ].join('\n');
  assert.equal(extractPdfText(Buffer.from(minimal, 'latin1')), 'Hello DeepStudy PDF text');
  assert.throws(() => extractPdfText(Buffer.from('not a pdf')), error => error.code === 'pdf-invalid');
  const noText = ['%PDF-1.4', '1 0 obj << /Length 4 >>', 'stream', 'q Q', 'endstream', 'endobj'].join('\n');
  assert.throws(() => extractPdfText(Buffer.from(noText, 'latin1')), error => error.code === 'pdf-no-text');
});

test('引擎设置：越界值被钳制、库里跟随全局、改分块后旧索引标过期', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      const call = body => handleLoopRoute('knowledge', post('knowledge', body), {});
      const created = await (await call({ op: 'create', title: '设置库' })).json();
      const libraryId = created.data.id;
      await startImport(call, libraryId, [
        { name: 'a.md', data: Buffer.from('# 甲\n\n进程调度决定谁先拿到 CPU。').toString('base64') },
      ]);
      const before = await (await call({ op: 'list' })).json();
      assert.equal(before.data.libraries.find(item => item.id === libraryId).index.stale, false);

      const saved = await (await call({
        op: 'engine-settings',
        settings: {
          profile: 'vector', topK: 99, vectorMultiplier: 0, keywordMultiplier: 42,
          rerank: 'keyword', rerankTopK: 500, chunkSize: 9000, chunkOverlap: 5000, vectorIndex: 'hnsw',
        },
      })).json();
      assert.equal(saved.data.settings.profile, 'vector');
      assert.equal(saved.data.settings.topK, 50);
      assert.equal(saved.data.settings.vectorMultiplier, 1);
      assert.equal(saved.data.settings.keywordMultiplier, 10);
      assert.equal(saved.data.settings.rerank, 'keyword');
      assert.equal(saved.data.settings.rerankTopK, 100);
      assert.equal(saved.data.settings.chunkSize, 8192);
      assert.ok(saved.data.settings.chunkOverlap <= 8191);
      assert.equal(saved.data.settings.vectorIndex, 'flat', 'hnsw 没实现，回落 flat，不假装有');

      const after = await (await call({ op: 'list' })).json();
      const card = after.data.libraries.find(item => item.id === libraryId);
      assert.equal(card.chunkSize, 8192, '库里没写死分块，就跟随全局');
      assert.equal(card.index.stale, true, '分块变了，旧索引要重建');
      assert.equal(after.data.engineSettings.topK, 50, '设置读回来还是那份');

      // 读一份不该改任何东西
      const read = await (await call({ op: 'engine-settings' })).json();
      assert.equal(read.data.settings.chunkSize, 8192);
      assert.equal(read.data.rebuiltNeeded, false);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('vector 画像没有可用模型：空结果 + vector-required，不拿关键词冒充', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      saveEngineSettings({ profile: 'vector' });
      const result = await searchKnowledge(dir, 'os', '进程', { retrieval: emptyRetrievalConfig() });
      assert.deepEqual(result.hits, []);
      assert.equal(result.warning, 'vector-required');
      saveEngineSettings({ profile: 'hybrid' });
      const back = await searchKnowledge(dir, 'os', '进程', { retrieval: emptyRetrievalConfig() });
      assert.equal(back.hits.length, 1, '改回 hybrid 后关键词照常工作');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('重排与返回条数：keyword 重排按命中分排序，topK 是硬上限', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      const built = await buildKnowledgeIndex({
        workspace: dir, libraryId: 'os', title: '操作系统基础',
        documents: [
          { id: 'a', title: '调度', source: 'os/a.md', text: '进程调度决定了谁先拿到 CPU。' },
          { id: 'b', title: '内存', source: 'os/b.md', text: '这里只提到一次进程，其余讲页表。' },
        ],
        chunkSize: 200, chunkOverlap: 0,
      });
      const reranked = await searchKnowledgeIndex(built.index, {
        workspace: dir, query: '进程 调度', topK: 2, profile: 'hybrid', rerank: 'keyword', rerankTopK: 50,
      });
      assert.equal(reranked.hits.length, 2);
      assert.equal(reranked.hits[0].title, '调度', '关键词分高的排前面');
      assert.ok(reranked.hits[0].score >= reranked.hits[1].score);
      const one = await searchKnowledgeIndex(built.index, {
        workspace: dir, query: '进程 调度', topK: 1, profile: 'hybrid',
      });
      assert.equal(one.hits.length, 1, 'topK 直接截断');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('索引版本化：发布新版本，重建期间旧版本照旧可读，取消不留半成品', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      const documents = [{ id: 'n1', title: '调度', source: 'os/a.md', text: '进程调度决定谁先拿到 CPU。'.repeat(20) }];
      const first = await buildKnowledgeIndex({
        workspace: dir, libraryId: 'os', title: '操作系统基础', documents, chunkSize: 120, chunkOverlap: 0,
      });
      assert.equal(first.cancelled, false);
      assert.equal(first.version, 1);
      assert.equal(readIndexMeta(dir, 'os').published, 1);
      assert.equal(readIndexMeta(dir, 'os').previous, 0);

      // 新版本已落盘、发布清单还没改：这一刻读到的必须还是旧版本。
      let duringBuild = null;
      const second = await buildKnowledgeIndex({
        workspace: dir, libraryId: 'os', title: '操作系统基础',
        documents: documents.concat([{ id: 'n2', title: '内存', source: 'os/b.md', text: '页表把虚拟地址翻成物理地址。' }]),
        chunkSize: 120, chunkOverlap: 0,
        options: { beforePublish: () => { duringBuild = readKnowledgeIndex(dir, 'os'); } },
      });
      assert.equal(second.version, 2);
      assert.equal(duringBuild.documents.length, 1, '重建期间读到的还是旧版本（1 篇）');
      const meta = readIndexMeta(dir, 'os');
      assert.equal(meta.published, 2);
      assert.equal(meta.previous, 1, '上一版留着，新版本读不出来时回退');
      assert.equal(readKnowledgeIndex(dir, 'os').documents.length, 2);
      assert.equal(await fs.stat(knowledgeIndexVersionFile(dir, 'os', 1)).then(() => true), true);

      // 取消：不发布新版本、清掉构建标记、旧版本照旧可读。
      const cancelled = await buildKnowledgeIndex({
        workspace: dir, libraryId: 'os', title: '操作系统基础',
        documents: [{ id: 'n3', title: '文件', source: 'os/c.md', text: '索引节点记录文件元数据。' }],
        chunkSize: 120, chunkOverlap: 0,
        options: { shouldCancel: () => true },
      });
      assert.equal(cancelled.cancelled, true);
      assert.equal(cancelled.summary, null);
      assert.equal(readIndexMeta(dir, 'os').published, 2, '取消不发布新版本');
      assert.equal(readIndexMeta(dir, 'os').building, null, '构建标记清掉');
      assert.equal(readKnowledgeIndex(dir, 'os').documents.length, 2, '旧版本照旧可读');
      await assert.rejects(fs.stat(knowledgeIndexVersionFile(dir, 'os', 3)), '半成品版本文件要删掉');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('旧版单文件索引在第一次读取时迁移成 version-1', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      const legacy = {
        version: 1, libraryId: 'os', title: '操作系统基础', model: '', dimensions: 0,
        chunkSize: 200, chunkOverlap: 0, builtAt: '2026-01-01T00:00:00.000Z',
        documents: [{ nodeId: 'old', title: '旧文档', source: 'os/old.md', chars: 5, chunks: 1 }],
        chunks: [{ id: 'old#0', nodeId: 'old', title: '旧文档', source: 'os/old.md', start: 0, text: '进程调度。', v: '' }],
      };
      const file = knowledgeIndexLegacyFile(dir, 'os');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify(legacy));

      const index = readKnowledgeIndex(dir, 'os');
      assert.equal(index.chunks.length, 1);
      assert.equal(readIndexMeta(dir, 'os').published, 1);
      assert.equal(await fs.stat(knowledgeIndexVersionFile(dir, 'os', 1)).then(() => true), true);
      await assert.rejects(fs.stat(file), '迁移完删掉旧文件');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('导入任务：完成回结果、取消停在开头、失败带原因码', async () => {
  const dir = await workspace();
  try {
    await withWorkspace(dir, async () => {
      const call = body => handleLoopRoute('knowledge', post('knowledge', body), {});
      const created = await (await call({ op: 'create', title: '任务库' })).json();
      const libraryId = created.data.id;

      // 完成：两篇都进库，任务里带逐篇结果与索引摘要。
      const done = await startImport(call, libraryId, [
        { name: 'a.md', data: Buffer.from('# 甲\n\n进程调度。').toString('base64') },
        { name: 'b.md', data: Buffer.from('# 乙\n\n页表与内存。').toString('base64') },
      ]);
      assert.equal(done.state, 'completed');
      assert.equal(done.kind, 'import');
      assert.equal(done.imported.length, 2);
      assert.ok(done.indexSummary.documents >= 2);
      const listed = await (await call({ op: 'tasks' })).json();
      assert.ok(listed.data.tasks.some(task => task.id === done.id), '任务列表读得到已结束的任务');

      // 取消：登记后立刻取消（中间没有 await），第一篇都还没开始导。
      const started = startKnowledgeTask({
        workspace: dir, kind: 'import', libraryId,
        files: [{ name: 'c.md', data: Buffer.from('# 丙\n\n文件系统。').toString('base64') }],
      });
      const cancelled = cancelKnowledgeTask(started.id);
      assert.equal(cancelled.cancelRequested, true);
      const settled = await waitTask(call, started.id);
      assert.equal(settled.state, 'cancelled');
      assert.deepEqual(settled.imported, []);
      assert.deepEqual(settled.skipped.map(item => item.reason), ['cancelled']);

      // 任务不存在：照实 404，不假装成功。
      const missing = await (await call({ op: 'task-cancel', taskId: 'kt-nope' })).json();
      assert.equal(missing.ok, false);
      assert.equal(missing.error.code, 'knowledge-task');

      // 失败：登记索引任务后把知识库删掉，重建找不到库 → failed + 原因码。
      const failing = startKnowledgeTask({ workspace: dir, kind: 'index', libraryId });
      rmSync(path.join(dir, '.learning', 'subjects', libraryId), { recursive: true, force: true });
      const failed = await waitTask(call, failing.id);
      assert.equal(failed.state, 'failed');
      assert.equal(failed.errorCode, 'knowledge-library');
      assert.equal(readKnowledgeTask(failing.id).state, 'failed', '终态任务从文件也读得到');
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('客户端接线：两个页签、卡片、建库表单与导入，文案中英齐全', async () => {
  const read = file => fs.readFile(new URL(`../../lib/loop/client/${file}`, import.meta.url), 'utf8');
  const knowledge = await read('knowledge.js');
  const { LOOP_ZH, LOOP_EN } = await import('../../lib/loop/client/locale-strings.js');
  assert.match(knowledge, /const KNOWLEDGE_TABS = \['libraries', 'video', 'engines'\]/);
  assert.match(knowledge, /loopT\('knowledge\.tab\.' \+ id\)/);
  assert.match(knowledge, /op: 'create'/);
  assert.match(knowledge, /op: 'link'/);
  assert.match(knowledge, /op: 'index'/);
  assert.match(knowledge, /op: 'import'/);
  assert.match(knowledge, /op: 'task'/);
  assert.match(knowledge, /op: 'task-cancel'/);
  assert.match(knowledge, /KNOWLEDGE_TASK_TERMINAL/);
  assert.match(knowledge, /knowledge\.import\.reason\./);
  assert.match(knowledge, /op: 'engine-settings'/);
  assert.match(knowledge, /function KnowledgeLibraryCard\(/);
  assert.match(knowledge, /function KnowledgeCreateForm\(/);
  assert.match(knowledge, /function KnowledgeEnginePage\(/);
  assert.match(knowledge, /function KnowledgeVideo\(/);
  assert.match(knowledge, /function knowledgeVideoTitle\(/, '无标题视频用 id 兜底，重复导入按标题更新');
  assert.match(knowledge, /knowledgePlainText\(hit\.excerpt\)/, '命中的摘要不能露出 Markdown 链接');
  assert.match(knowledge, /onImported: library => \{ setTab\('libraries'\)/, '导入后回知识库页签');
  assert.match(knowledge, /knowledge\.engine\.profile\./);
  for (const key of [
    'knowledge.tabsAria', 'knowledge.tab.libraries', 'knowledge.tab.engines',
    'knowledge.create.open', 'knowledge.create.title', 'knowledge.create.mode.new', 'knowledge.create.mode.link',
    'knowledge.create.chunkSize', 'knowledge.create.chunkOverlap', 'knowledge.create.topK', 'knowledge.create.modelLabel',
    'knowledge.create.submitNew', 'knowledge.create.submitLink', 'knowledge.create.cancel',
    'knowledge.card.documents', 'knowledge.card.chunks', 'knowledge.card.noIndex', 'knowledge.card.stale',
    'knowledge.card.select', 'knowledge.card.picked', 'knowledge.card.reindex', 'knowledge.card.selected',
    'knowledge.index.meta', 'knowledge.index.done', 'knowledge.index.building',
    'knowledge.task.kind.import', 'knowledge.task.kind.index', 'knowledge.task.cancel',
    'knowledge.task.cancelling', 'knowledge.task.cancelled', 'knowledge.task.failed',
    'knowledge.task.phase.queued', 'knowledge.task.phase.importing', 'knowledge.task.phase.indexing',
    'knowledge.task.phase.chunk', 'knowledge.task.phase.embed', 'knowledge.task.phase.write', 'knowledge.task.phase.done',
    'knowledge.import.reason.cancelled', 'knowledge.import.reason.task-lost', 'knowledge.import.reason.task-failed',
    'knowledge.import.title', 'knowledge.import.lead', 'knowledge.import.pick', 'knowledge.import.submit',
    'knowledge.import.empty', 'knowledge.import.done', 'knowledge.import.skipped',
    'knowledge.import.reason.file-type', 'knowledge.import.reason.file-too-large', 'knowledge.import.reason.pdf-no-text',
    'knowledge.engine.aria', 'knowledge.engine.lead', 'knowledge.engine.ready', 'knowledge.engine.needs-config',
    'knowledge.engine.unavailable', 'knowledge.engine.vectorOn', 'knowledge.engine.vectorOff',
    'knowledge.engine.local-keyword.name', 'knowledge.engine.local-keyword.desc',
    'knowledge.engine.local-vector.name', 'knowledge.engine.local-vector.desc',
    'knowledge.engine.pageindex-cloud.name', 'knowledge.engine.pageindex-cloud.desc',
    'knowledge.engine.tencent-ima.name', 'knowledge.engine.tencent-ima.desc',
    'knowledge.engine.graphrag.name', 'knowledge.engine.graphrag.desc',
    'knowledge.engine.open', 'knowledge.engine.back', 'knowledge.engine.env',
    'knowledge.engine.envNone', 'knowledge.engine.envKey', 'knowledge.engine.envInstall', 'knowledge.engine.envSetup',
    'knowledge.engine.notConnectedHint', 'knowledge.engine.retrieval', 'knowledge.engine.chunking',
    'knowledge.engine.effectQuery', 'knowledge.engine.effectRebuild',
    'knowledge.engine.profile.hybrid', 'knowledge.engine.profile.hybrid.desc',
    'knowledge.engine.profile.vector', 'knowledge.engine.profile.vector.desc',
    'knowledge.engine.keywordOnlyHint', 'knowledge.engine.topK',
    'knowledge.engine.vectorMultiplier', 'knowledge.engine.keywordMultiplier',
    'knowledge.engine.rerank', 'knowledge.engine.rerank.none', 'knowledge.engine.rerank.keyword',
    'knowledge.engine.rerankTopK', 'knowledge.engine.rerankHint',
    'knowledge.engine.chunkSize', 'knowledge.engine.chunkOverlap', 'knowledge.engine.chunkHint',
    'knowledge.engine.vectorIndex.flat', 'knowledge.engine.vectorIndex.flat.desc',
    'knowledge.engine.vectorIndex.hnsw', 'knowledge.engine.vectorIndex.hnsw.desc', 'knowledge.engine.vectorIndexHint',
    'knowledge.engine.save', 'knowledge.engine.saving', 'knowledge.engine.saved', 'knowledge.engine.limitsNote',
    'knowledge.warning.vectorRequired',
    'knowledge.engine.pageindex-oss.name', 'knowledge.engine.pageindex-oss.desc',
    'knowledge.engine.weknora.name', 'knowledge.engine.weknora.desc',
    'knowledge.engine.kiwix.name', 'knowledge.engine.kiwix.desc',
    'knowledge.engine.configure', 'knowledge.engine.setup',
    'knowledge.engine.category.local', 'knowledge.engine.category.cloud', 'knowledge.engine.category.selfHosted',
    'knowledge.engine.unavailableTitle', 'knowledge.engine.unavailableHelp', 'knowledge.engine.envTitle',
    'knowledge.engine.readyHelp', 'knowledge.engine.needsConfigHelp',
    'knowledge.engine.fields', 'knowledge.engine.fields.pageindex-cloud', 'knowledge.engine.fields.pageindex-oss',
    'knowledge.engine.fields.graphrag', 'knowledge.engine.fields.tencent-ima',
    'knowledge.engine.fields.weknora', 'knowledge.engine.fields.kiwix',
    'knowledge.engine.configPreview', 'knowledge.engine.configPreviewHint',
  ]) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
    assert.equal(/[\u4e00-\u9fa5]/.test(LOOP_EN[key]), false, `英文值不能含中文：${key}`);
  }
});

test('知识引擎 UI：品牌图标、分类、未接入说明与需配置提示', async () => {
  const read = file => fs.readFile(new URL(`../../lib/loop/client/${file}`, import.meta.url), 'utf8');
  const knowledge = await read('knowledge.js');
  const brands = await read('brands.js');
  const css = await read('style.css');
  const build = await fs.readFile(new URL('../../scripts/build-loop-client.mjs', import.meta.url), 'utf8');
  const { LOOP_ZH, LOOP_EN } = await import('../../lib/loop/client/locale-strings.js');
  assert.ok(build.indexOf("'brands.js'") < build.indexOf("'knowledge.js'"), '品牌模块先于知识中心加载');
  assert.match(knowledge, /const KNOWLEDGE_ENGINE_KINDS = \{/);
  assert.match(knowledge, /function knowledgeEngineKind\(id\)/);
  assert.match(knowledge, /h\(LoopBrandLogo, \{ id: item\.id, size: 34 \}\)/);
  assert.match(knowledge, /h\(LoopBrandLogo, \{ id: engine\.id, size: 44 \}\)/);
  assert.match(knowledge, /knowledge\.engine\.category\./);
  assert.match(knowledge, /loop-kn-engine-unavailable/);
  assert.match(knowledge, /knowledge\.engine\.unavailableTitle/);
  assert.match(knowledge, /knowledge\.engine\.unavailableHelp/);
  assert.match(knowledge, /knowledge\.engine\.needsConfigHelp/);
  assert.match(knowledge, /knowledge\.engine\.fields\./);
  assert.match(knowledge, /loop-kn-engine-section is-preview/);
  assert.match(knowledge, /knowledge\.engine\.configPreview/);
  for (const id of ['local-keyword', 'local-vector', 'pageindex-cloud', 'pageindex-oss', 'graphrag', 'tencent-ima', 'weknora', 'kiwix']) {
    assert.ok(knowledge.includes(`'${id}': '`), `知识引擎分类缺 ${id}`);
    assert.ok(brands.includes(id), `引擎 ${id} 缺品牌图标`);
  }
  assert.match(css, /\.loop-kn-engine-cardhead\b/);
  assert.match(css, /\.loop-kn-engine-pagehead\b/);
  assert.match(css, /\.loop-kn-engine-unavailable\b/);
  assert.match(css, /\.loop-kn-engine-fields\b/);
  assert.equal(/[\u4e00-\u9fa5]/.test(LOOP_EN['knowledge.engine.fields.weknora']), false);
  assert.ok(LOOP_ZH['knowledge.engine.vectorOff'].includes('嵌入模型'), '缺嵌入模型时应指向设置里的实际页面名');
});
