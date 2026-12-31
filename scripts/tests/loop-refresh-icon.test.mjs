import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';

test('顶部刷新图标：圆弧与箭头在 (20.5, 8.1) 合拢，不再用错位的方形旗标', async () => {
  const runtime = await fs.readFile(new URL('../../lib/loop/client/runtime.js', import.meta.url), 'utf8');
  const line = runtime.split('\n').find(l => l.includes("name === 'refresh'"));
  assert.ok(line, '缺少 refresh 图标定义');
  // 旧版：M19.5 8.5V4l-2.1 2.1A8 8 0 1 0 20 12 + M19.5 4h-4，圆在 (20,12) 收口，
  // 箭头却是 (19.5,4)→(15.5,4) 的横杠，18px 下像挂在圆外的方块。
  assert.doesNotMatch(line, /M19\.5 8\.5V4/);
  // 新版圆弧终点 = 箭头拐点 = (20.5, 8.1)。
  assert.match(line, /M20\.5 12a8\.5 8\.5 0 1 1-8\.5-8\.5c2\.38 0 4\.66\.95 6\.36 2\.59l2\.14 2\.01/);
  assert.match(line, /M20\.5 4v4\.1h-4\.1/);
});
