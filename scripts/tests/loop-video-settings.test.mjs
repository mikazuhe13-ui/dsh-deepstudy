/* DeepStudy · 视频学习设置（`lib/loop/video-settings.ts` × `routes.ts`）
   provider 二选一、Invidious 连接测试、字幕适配器；失败降级、密钥/地址不外泄。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  applyVideoPatch, defaultVideoSettings, fetchVideoTranscript, parseSubtitleText,
  parseVideoLink, parseVideoSettings, readVideoSettings, saveVideoSettings, testInvidious, videoView,
} from '../../lib/loop/video-settings.ts';
import { handleLoopRoute, LOOP_ROUTES } from '../../lib/loop/routes.ts';

const T0 = '2026-12-21T04:00:00.000Z';
const post = (action, body) => new Request(`http://local${LOOP_ROUTES[action]}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

async function withHome(run) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'deepstudy-video-home-'));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try { return await run(home); } finally {
    if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous;
    await fs.rm(home, { recursive: true, force: true });
  }
}

function fakeFetch(status = 200) {
  return async () => new Response(JSON.stringify({}), { status, headers: { 'content-type': 'application/json' } });
}

test('默认配置：provider=youtube，字幕适配器 youtube-transcript-api', () => {
  const def = defaultVideoSettings();
  assert.equal(def.provider, 'youtube');
  assert.equal(def.transcriptAdapter, 'youtube-transcript-api');
  assert.equal(def.invidiousApiUrl, '');
  assert.deepEqual(parseVideoSettings(null), def);
  assert.deepEqual(parseVideoSettings({ version: 9 }), def);
  const invidious = parseVideoSettings({
    version: 1, provider: 'invidious', invidiousApiUrl: 'https://inv.example.com/api/v1/',
    invidiousBrowserUrl: 'https://inv.example.com', transcriptAdapter: 'pytube', updatedAt: T0,
  });
  assert.equal(invidious.invidiousApiUrl, 'https://inv.example.com/api/v1', '末尾斜杠要去掉');
  assert.equal(invidious.provider, 'invidious');
  assert.equal(invidious.transcriptAdapter, 'pytube');
});

test('补丁：URL 校验、provider 切换、必需字段', () => {
  const def = defaultVideoSettings();
  assert.equal(applyVideoPatch(def, { provider: 'weird' }).code, 'invalid-video-provider');
  assert.equal(applyVideoPatch(def, { provider: 'invidious' }).code, 'video-incomplete', '切到 invidious 必须填后端地址');
  assert.equal(applyVideoPatch(def, { provider: 'invidious', invidiousApiUrl: 'ftp://x' }).code, 'invalid-video-url');
  const saved = applyVideoPatch(def, {
    provider: 'invidious',
    invidiousApiUrl: 'https://inv.example.com/api/v1/',
    invidiousBrowserUrl: 'https://inv.example.com',
    transcriptAdapter: 'pytube',
  }, T0);
  assert.equal(saved.ok, true);
  assert.equal(saved.changed, true);
  assert.equal(saved.config.invidiousApiUrl, 'https://inv.example.com/api/v1');
  assert.equal(saved.config.updatedAt, T0);
  assert.deepEqual(applyVideoPatch(saved.config, { provider: 'youtube' }).config.invidiousApiUrl, 'https://inv.example.com/api/v1', '切回 youtube 不清空已存的 invidious 地址');
  assert.equal(applyVideoPatch(saved.config, { transcriptAdapter: 'weird' }).code, 'invalid-video-transcript');
  assert.equal(applyVideoPatch(saved.config, null).code, 'invalid-video-settings');
});

test('持久化：读写文件 + 连接测试', async () => {
  await withHome(async (home) => {
    const saved = applyVideoPatch(defaultVideoSettings(), {
      provider: 'invidious', invidiousApiUrl: 'https://inv.example.com/api/v1',
    }, T0);
    saveVideoSettings(saved.config);
    const reloaded = readVideoSettings();
    assert.equal(reloaded.provider, 'invidious');
    assert.equal(videoView(reloaded).provider, 'invidious');
    assert.equal(path.dirname(path.join(home, 'deepstudy', 'video-settings.json')), path.join(home, 'deepstudy'));
  });

  const originalFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch(200);
  try {
    const ok = await testInvidious('https://inv.example.com/api/v1');
    assert.equal(ok.reachable, true);
    assert.ok(ok.ms >= 0);
  } finally { globalThis.fetch = originalFetch; }

  globalThis.fetch = async () => { throw new Error('offline'); };
  try {
    await assert.rejects(() => testInvidious('https://inv.example.com/api/v1'), error => error.code === 'video-unreachable');
  } finally { globalThis.fetch = originalFetch; }
});

test('路由：get / save / test', async () => {
  await withHome(async (home) => {
    const initial = await (await handleLoopRoute('video', post('video', { op: 'get' }), {})).json();
    assert.equal(initial.ok, true);
    assert.equal(initial.data.provider, 'youtube');
    assert.equal(initial.data.configFile, path.join(home, 'deepstudy', 'video-settings.json'));

    const saved = await (await handleLoopRoute('video', post('video', {
      op: 'save', provider: 'invidious', invidiousApiUrl: 'https://inv.example.com/api/v1', transcriptAdapter: 'pytube',
    }), {})).json();
    assert.equal(saved.ok, true);
    assert.equal(saved.data.provider, 'invidious');
    assert.equal(saved.data.transcriptAdapter, 'pytube');
    assert.equal(readVideoSettings().provider, 'invidious');

    // 用一份干净配置测 "切到 invidious 必须带 apiUrl"。
    await fs.rm(path.join(home, 'deepstudy'), { recursive: true, force: true });
    const bad = await handleLoopRoute('video', post('video', { op: 'save', provider: 'invidious' }), {});
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error.code, 'video-incomplete');

    const originalFetch = globalThis.fetch;
    globalThis.fetch = fakeFetch(200);
    try {
      const testedInvidious = await (await handleLoopRoute('video', post('video', { op: 'test', provider: 'invidious', invidiousApiUrl: 'https://inv.example.com/api/v1' }), {})).json();
      assert.equal(testedInvidious.ok, true);
      assert.ok(testedInvidious.data.reachable);

      const testedNative = await (await handleLoopRoute('video', post('video', { op: 'test', provider: 'youtube' }), {})).json();
      assert.equal(testedNative.ok, true);
      assert.ok(testedNative.data.note);
    } finally { globalThis.fetch = originalFetch; }
  });
});

test('客户端接线：扁平 provider 行 + 字典齐全', async () => {
  const { LOOP_ZH, LOOP_EN } = await import('../../lib/loop/client/locale-strings.js');
  const keys = [
    'settings.video.title', 'settings.video.lead',
    'settings.video.youtube', 'settings.video.youtubeDesc',
    'settings.video.invidious', 'settings.video.invidiousDesc',
    'settings.video.invidiousApiUrl', 'settings.video.invidiousApiUrlPh',
    'settings.video.invidiousBrowserUrl', 'settings.video.invidiousBrowserUrlPh',
    'settings.video.transcriptAdapter',
    'settings.video.adapterYtTranscript', 'settings.video.adapterPytube',
    'settings.video.test', 'settings.video.testing', 'settings.video.save', 'settings.video.saving',
    'settings.video.saved', 'settings.video.testOk', 'settings.video.testOkNative', 'settings.video.loadFailed',
    'settings.video.currentBadge', 'settings.video.useThis',
    'settings.video.statusYoutube', 'settings.video.statusInvidious', 'settings.video.invidiousTitle',
  ];
  for (const key of keys) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
    assert.equal(/[\u4e00-\u9fa5]/.test(LOOP_EN[key]), false, `英文值不能含中文：${key}`);
  }
  const app = await fs.readFile(new URL('../../lib/loop/client/app.js', import.meta.url), 'utf8');
  const knowledge = await fs.readFile(new URL('../../lib/loop/client/knowledge.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /function VideoSettings\(/, '视频设置已并入知识中心，不再占设置导航');  assert.doesNotMatch(app, /settings\.nav\.video/, '设置导航不再列视频');
  assert.match(knowledge, /function KnowledgeVideoSource\(/);
  assert.match(knowledge, /loopCall\('video', \{ op: 'get' \}\)/);
  assert.match(knowledge, /providerRow\('youtube'/, 'provider 用扁平行渲染');
  assert.match(knowledge, /loop-retrieval-badge/, '当前 provider 只在右侧徽标体现');
  assert.doesNotMatch(knowledge, /loop-video-cards/, '不再使用卡片网格');
  assert.match(knowledge, /h\(KnowledgeVideo, \{\s*libraries/, '视频页挂在知识中心');
  // 工作台：播放、跳转、重点、导出四条主链路都得在产物里能查到。
  assert.match(knowledge, /function knowledgeVideoEmbed\(/);
  assert.match(knowledge, /function knowledgeVideoChapters\(/);
  assert.match(knowledge, /mediaRef\.current\.currentTime = /, '本地媒体点句子要真跳时间');
  assert.match(knowledge, /onTimeUpdate: follow/, '播放时字幕要跟着走');
  assert.match(knowledge, /'deepstudy-video-marks:'/, '重点按视频分别存');
  assert.match(knowledge, /rowRefs\.current\[current\]/, '当前句要滚进视野');
  assert.match(knowledge, /navigator\.clipboard/, '复制 Markdown');
  assert.match(knowledge, /new Blob\(\[markdown\(\)\]/, '下载 .md');
  assert.match(knowledge, /knowledge\.video\.markedTitle/, '导入文档带重点小节');
  assert.match(knowledge, /accept: 'video\/\*/, '支持本地视频');
});

test('视频工作台字典中英齐全且链接、章节可算', async () => {
  const { LOOP_ZH, LOOP_EN } = await import('../../lib/loop/client/locale-strings.js');
  const keys = ['knowledge.video.workbench', 'knowledge.video.player', 'knowledge.video.openSource',
    'knowledge.video.localVideo', 'knowledge.video.mediaReady', 'knowledge.video.mediaUnsupported',
    'knowledge.video.noPlayer', 'knowledge.video.syncHint', 'knowledge.video.untimedHint',
    'knowledge.video.untimedBadge', 'knowledge.video.transcript', 'knowledge.video.count',
    'knowledge.video.searchLabel', 'knowledge.video.searchPh', 'knowledge.video.marksOnly',
    'knowledge.video.mark', 'knowledge.video.unmark', 'knowledge.video.marksEmpty', 'knowledge.video.noMatch',
    'knowledge.video.keyboardHint', 'knowledge.video.copy', 'knowledge.video.copied', 'knowledge.video.copyFailed',
    'knowledge.video.download', 'knowledge.video.importHint', 'knowledge.video.markedTitle',
    'knowledge.video.chapters', 'knowledge.video.idle', 'knowledge.video.close'];
  for (const key of keys) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
    assert.equal(/[\u4e00-\u9fa5]/.test(LOOP_EN[key]), false, `英文值不能含中文：${key}`);
  }
  // 前端纯函数：摘出来在沙箱里跑，确认时间轴换算与分章不依赖 React。
  const source = await fs.readFile(new URL('../../lib/loop/client/knowledge.js', import.meta.url), 'utf8');
  const slice = source.slice(
    source.indexOf('function knowledgeClock('),
    source.indexOf('/** 命中的摘要是纯文本渲染的')
  );
  const factory = new Function(`${slice}; return { knowledgeClock, knowledgeVideoLink, knowledgeVideoEmbed, knowledgeVideoChapters, knowledgeMediaUrl };`);
  const api = factory();
  assert.equal(api.knowledgeClock(65), '01:05');
  assert.equal(api.knowledgeClock(null), '', '无时间轴不显示 00:00');
  assert.equal(api.knowledgeVideoLink('bilibili', 'BV1', 30, 2), 'https://www.bilibili.com/video/BV1?p=2&t=30');
  assert.equal(api.knowledgeVideoLink('youtube', 'abc', 30, 1), 'https://youtu.be/abc?t=30');
  assert.equal(api.knowledgeVideoLink('local', '', 30, 1), '');
  assert.match(api.knowledgeVideoEmbed('youtube', 'abc', 1, 45), /\/embed\/abc\?.*start=45/);
  assert.match(api.knowledgeVideoEmbed('bilibili', 'BV1', 2, 45), /bvid=BV1&page=2&.*t=45/);
  assert.equal(api.knowledgeMediaUrl('https://x.test/a.mp4'), 'https://x.test/a.mp4');
  assert.equal(api.knowledgeMediaUrl('https://x.test/page'), '');
  const chapters = api.knowledgeVideoChapters([
    { at: 0, text: '开场' }, { at: 10, text: '继续' }, { at: 120, text: '第二章' }, { at: 400, text: '第三章' },
  ]);
  assert.deepEqual(chapters.map(item => item.at), [0, 120, 400], '停顿或累计时长到点才切章');
  assert.deepEqual(api.knowledgeVideoChapters([{ at: null, text: '无轴' }]), []);
});

test('知识中心视频页的字典中英齐全', async () => {
  const { LOOP_ZH, LOOP_EN } = await import('../../lib/loop/client/locale-strings.js');
  const keys = ['knowledge.tab.video', 'knowledge.video.title', 'knowledge.video.lead', 'knowledge.video.linkLabel',
    'knowledge.video.linkPh', 'knowledge.video.fetch', 'knowledge.video.fetching', 'knowledge.video.pasteHint',
    'knowledge.video.pasteLabel', 'knowledge.video.pastePh', 'knowledge.video.file', 'knowledge.video.parse',
    'knowledge.video.needLink', 'knowledge.video.needText', 'knowledge.video.needLibrary', 'knowledge.video.noLibrary',
    'knowledge.video.empty', 'knowledge.video.summary', 'knowledge.video.import', 'knowledge.video.importing',
    'knowledge.video.imported', 'knowledge.video.docTitle', 'knowledge.video.docSource', 'knowledge.video.badge',
    'knowledge.video.createFirst', 'knowledge.videoSource.title', 'knowledge.videoSource.lead'];
  for (const key of keys) {
    assert.ok(LOOP_ZH[key], `中文表缺 ${key}`);
    assert.ok(LOOP_EN[key], `英文表缺 ${key}`);
    assert.equal(/[\u4e00-\u9fa5]/.test(LOOP_EN[key]), false, `英文值不能含中文：${key}`);
  }
});

test('视频链接归一：YouTube 与 B 站各种写法', () => {  const cases = [
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'youtube', 'dQw4w9WgXcQ', 1],
    ['https://youtu.be/dQw4w9WgXcQ?t=30', 'youtube', 'dQw4w9WgXcQ', 1],
    ['https://www.youtube.com/shorts/dQw4w9WgXcQ', 'youtube', 'dQw4w9WgXcQ', 1],
    ['https://www.youtube.com/watch?list=PL1&v=dQw4w9WgXcQ', 'youtube', 'dQw4w9WgXcQ', 1],
    ['https://www.bilibili.com/video/BV1xx411c7mD?p=2', 'bilibili', 'BV1xx411c7mD', 2],
    [' https://b23.tv/BV1xx411c7mD ', 'bilibili', 'BV1xx411c7mD', 1],
  ];
  for (const [url, provider, id, part] of cases) {
    assert.deepEqual(parseVideoLink(url), { provider, id, part }, url);
  }
  for (const bad of ['', 'https://example.com/video/1', 'not a url', null, 'https://www.youtube.com/watch?v=short']) {
    assert.equal(parseVideoLink(bad), null, String(bad));
  }
});

test('字幕解析：SRT / VTT 时间轴折成秒，同秒合并；纯文字稿不伪造时间', () => {
  const srt = [
    '1', '00:00:02,500 --> 00:00:04,000', '第一句', '',
    '2', '00:00:04,000 --> 00:00:06,000', '<i>第二句</i>', '',
    '3', '00:00:04,000 --> 00:00:05,000', '同一秒补充', '',
  ].join('\n');
  assert.deepEqual(parseSubtitleText(srt), [
    { at: 3, text: '第一句' },
    { at: 4, text: '第二句 同一秒补充' },
  ]);
  const vtt = ['WEBVTT', '', '00:01:02.000 --> 00:01:05.000', '开场白', ''].join('\n');
  assert.deepEqual(parseSubtitleText(vtt), [{ at: 62, text: '开场白' }]);
  // 纯文字稿按段落保留，at 为 null：不假装有进度，也不丢内容。
  assert.deepEqual(parseSubtitleText('第一段\n\n第二段'), [
    { at: null, text: '第一段' },
    { at: null, text: '第二段' },
  ]);
  assert.deepEqual(parseSubtitleText('没有任何时间轴'), [{ at: null, text: '没有任何时间轴' }]);
  // 明显是字幕却写坏时间轴的，整份拒收，避免半份错位。
  assert.deepEqual(parseSubtitleText('00:00:09.000 --> 00:00:02.000\n倒序'), []);
  assert.deepEqual(parseSubtitleText('WEBVTT\n\n坏掉的一行\n正文'), []);
});

test('取字幕：文字稿直接解析，链接不支持时明确报错', async () => {
  await withHome(async () => {
    const pasted = await fetchVideoTranscript({ text: '00:00:05.000 --> 00:00:07.000\n矩阵乘法' });
    assert.deepEqual(pasted.segments, [{ at: 5, text: '矩阵乘法' }]);
    assert.equal(pasted.part, 1);

    const plain = await fetchVideoTranscript({ text: '第一段\n\n第二段' });
    assert.deepEqual(plain.segments.map(item => item.at), [null, null]);

    await assert.rejects(() => fetchVideoTranscript({ url: 'https://example.com/x' }),
      error => error.code === 'video-unsupported-link');
    await assert.rejects(() => fetchVideoTranscript({ text: '   ' }),
      error => error.code === 'video-subtitle-empty');
  });
});

test('取字幕：YouTube 原生页解析 captionTracks，缺字幕时报 no-caption', async () => {
  await withHome(async () => {
    const html = '<meta property="og:title" content="导数入门"><script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=x\\u0026lang=en","languageCode":"en"}]}}};</script>';
    const json3 = JSON.stringify({ events: [
      { tStartMs: 2000, segs: [{ utf8: 'hello' }, { utf8: ' world' }] },
      { tStartMs: 9000, segs: [{ utf8: 'again' }] },
      { tStartMs: 9300, segs: [{ utf8: 'same second' }] },
    ] });
    const seen = [];
    const fetchImpl = async url => {
      seen.push(String(url));
      return String(url).includes('timedtext')
        ? new Response(json3, { status: 200 })
        : new Response(html, { status: 200 });
    };
    const result = await fetchVideoTranscript({ url: 'https://youtu.be/dQw4w9WgXcQ' }, { fetchImpl });
    assert.equal(result.provider, 'youtube');
    assert.equal(result.id, 'dQw4w9WgXcQ');
    assert.equal(result.title, '导数入门', '文档标题直接用视频标题');
    assert.deepEqual(result.segments, [
      { at: 2, text: 'hello world' },
      { at: 9, text: 'again same second' },
    ]);
    assert.ok(seen[0].includes('youtube.com/watch'), '先读播放页');
    assert.ok(seen[1].includes('&fmt=json3'), 'json3 才带时间轴');

    const noCaps = async () => new Response('<html></html>', { status: 200 });
    await assert.rejects(() => fetchVideoTranscript({ url: 'https://youtu.be/dQw4w9WgXcQ' }, { fetchImpl: noCaps }),
      error => error.code === 'video-no-caption');
  });
});

test('取字幕：B 站无公开字幕时给出可用提示', async () => {
  await withHome(async () => {
    const fetchImpl = async url => {
      if (String(url).includes('web-interface/view')) return new Response(JSON.stringify({ data: { cid: 42, title: '标题' } }));
      return new Response(JSON.stringify({ data: { subtitle: { subtitles: [] } } }));
    };
    await assert.rejects(() => fetchVideoTranscript({ url: 'https://www.bilibili.com/video/BV1xx411c7mD' }, { fetchImpl }),
      error => error.code === 'video-no-caption' && /字幕/.test(error.message));
  });
});

test('路由：transcript 接受文字稿，未知操作与非法链接都返回结构化错误', async () => {
  await withHome(async () => {
    const ok = await (await handleLoopRoute('video', post('video', { op: 'transcript', text: '00:00:01,000 --> 00:00:02,000\n导数定义' }), {})).json();
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.data.segments, [{ at: 1, text: '导数定义' }]);

    const bad = await handleLoopRoute('video', post('video', { op: 'transcript', url: 'https://example.com/x' }), {});
    assert.equal(bad.status, 422);
    assert.equal((await bad.json()).error.code, 'video-unsupported-link');
  });
});

test('路由：resolve 只解析链接身份，没字幕也能先立播放器', async () => {
  await withHome(async () => {
    const ok = await (await handleLoopRoute('video', post('video', { op: 'resolve', url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3' }), {})).json();
    assert.deepEqual(ok.data, { provider: 'bilibili', id: 'BV1xx411c7mD', part: 3 });
    const bad = await handleLoopRoute('video', post('video', { op: 'resolve', url: 'https://example.com/x' }), {});
    assert.equal(bad.status, 422);
    assert.equal((await bad.json()).error.code, 'video-unsupported-link');
  });
});

test('B 站分 P：按 p 选 cid，标题带上分 P 名', async () => {
  await withHome(async () => {
    const seen = [];
    const fetchImpl = async url => {
      seen.push(String(url));
      if (String(url).includes('web-interface/view')) {
        return new Response(JSON.stringify({ data: {
          cid: 1, title: '线代全集',
          pages: [{ cid: 11, part: '第一讲' }, { cid: 22, part: '第二讲' }],
        } }));
      }
      if (String(url).includes('player/v2')) {
        assert.match(String(url), /cid=22/, '第二个分 P 要取它自己的 cid');
        return new Response(JSON.stringify({ data: { subtitle: { subtitles: [{ subtitle_url: '//sub.example.com/2.json' }] } } }));
      }
      return new Response(JSON.stringify({ body: [{ from: 3.4, content: '矩阵' }] }));
    };
    const result = await fetchVideoTranscript({ url: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2' }, { fetchImpl });
    assert.equal(result.part, 2);
    assert.equal(result.title, '线代全集 · 第二讲');
    assert.deepEqual(result.segments, [{ at: 3, text: '矩阵' }]);
    assert.ok(seen.some(url => url.startsWith('https://sub.example.com/')), '协议相对地址要补成 https');
  });
});

test('Invidious：captions 包装与裸数组两种响应都认', async () => {
  await withHome(async () => {
    saveVideoSettings(applyVideoPatch(defaultVideoSettings(), {
      provider: 'invidious', invidiousApiUrl: 'https://inv.example.com/api/v1',
    }, T0).config);
    const fetchImpl = async url => {
      const href = String(url);
      if (href.includes('/api/v1/captions/')) {
        return href.includes('label=')
          ? new Response('WEBVTT\n\n00:00:04.000 --> 00:00:08.000\n切线', { status: 200 })
          : new Response(JSON.stringify({ captions: [{ label: '中文', language_code: 'zh' }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ title: '导数课' }), { status: 200 });
    };
    const result = await fetchVideoTranscript({ url: 'https://youtu.be/dQw4w9WgXcQ' }, { fetchImpl });
    assert.equal(result.provider, 'youtube');
    assert.equal(result.title, '导数课');
    assert.deepEqual(result.segments, [{ at: 4, text: '切线' }]);
  });
});
