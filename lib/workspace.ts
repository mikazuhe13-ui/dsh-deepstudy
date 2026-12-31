// 学习工作区在哪：读 ~/.dsh/deepstudy-config.yaml 的 `workspace`。
//
// 只读、无副作用，刻意不走 bin/deepstudy.mjs 的 installPayload：那个函数会建目录、
// 迁移配置、写回文件，适合安装时跑一次，不适合每次开面板都跑。
// 没有有效配置时使用 ~/DeepStudy。读取始终不创建目录。
//
// 这个文件有两种真实形态，都得认：
//   1. 安装器写的：`# 注释` + 一个 JSON 对象（bin/deepstudy.mjs 的 JSON.stringify）。
//      这**是合法 YAML**（多行流式映射），PyYAML 读得了，但本仓库的 YAML 子集解析器
//      按设计不支持多行流式映射——所以它要单独兜一下。
//   2. 手改过的：普通块映射 `workspace: "/path"`。
// 两种都读不出来才算「没配置」。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseYaml } from './yaml.ts';

/** DSH 的 home：环境变量优先，其次是 ~/.dsh。 */
export function dshHome(): string {
  return process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
}

export const CONFIG_NAME = 'deepstudy-config.yaml';
/** 插件在 DSH home 下的数据目录（任务、实验、学习区登记表、笔记连接器）。 */
export const DSH_DATA_DIR_NAME = 'deepstudy';
/** 学习工作区里的插件数据目录（事件、题库、画像、模式）。 */
export const WORKSPACE_DATA_DIR_NAME = '.deepstudy';

export function configFile(): string {
  return path.join(dshHome(), CONFIG_NAME);
}

/** 先按 YAML 读；读不动再看它是不是「注释 + JSON」。读不出来返回 null（调用方决定报不报错）。 */
export function readConfigObject(file: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = parseYaml(text, { file });
    // 解析器给的是 unknown：这里按运行期已有的「是对象才算配置」收窄（不是断言对象一定长什么样）
    if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
  } catch {
    // 落到下面的 JSON 兜底：安装器写的就是 JSON
  }
  try {
    const jsonText = text.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n').trim();
    const parsed = JSON.parse(jsonText);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function stringField(file: string, key: string): string {
  const parsed = readConfigObject(file);
  const value = parsed && parsed[key];
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

/**
 * 原生 config（`Config.workspace`，volatile）优先于安装器写的 YAML。
 *
 * 为什么是模块级的「来源」而不是给每个调用点加参数：读工作区的调用点有几十处
 *（阅读端路由、原生工具、监听、导出…），让它们各自认识「原生 config」等于把同一份
 * 优先级判断抄几十遍。这里只留一处，`bin/dsh-plugin.ts` 在 apply 时接上 volatile 引用。
 * 引用为空 / 抛错时**静默退回** YAML——那是安装器与 standalone 安装唯一的事实。
 */
let workspaceOverride: (() => string) | null = null;

/**
 * 接上原生 config 的 workspace 来源；传 null 拆除。返回**拆除函数**：
 * 它只清自己接上的那一份——同一进程里两个实例先后接过这个引用时，先走的那次
 * 卸载不该把后接的那份抹掉（模块级单例，所以「谁接的谁拆」只能靠闭包比身份）。
 */
export function setWorkspaceOverride(source: (() => string) | null): () => void {
  const next = typeof source === 'function' ? source : null;
  workspaceOverride = next;
  return () => {
    if (workspaceOverride === next) workspaceOverride = null;
  };
}

export function studyAreaRegistryFile(file: string = configFile()): string {
  return path.join(path.dirname(file), DSH_DATA_DIR_NAME, 'study-dirs.json');
}

export function readStudyAreaRegistry(file: string = studyAreaRegistryFile()): Record<string, unknown> {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

/** 学习工作区里的插件数据目录：`<workspace>/.deepstudy`。 */
export function studyDataDir(workspace: string): string {
  return path.join(workspace, WORKSPACE_DATA_DIR_NAME);
}

export function defaultStudyWorkspace(): string {
  return path.join(os.homedir(), 'DeepStudy');
}

export function isDefaultStudyWorkspace(dir: string): boolean {
  return Boolean(dir) && path.relative(defaultStudyWorkspace(), dir) === '';
}

function workspaceSetting(file: string) {
  const selected = readStudyAreaRegistry(studyAreaRegistryFile(file)).defaultDir;
  if (typeof selected === 'string' && path.isAbsolute(selected) && !selected.includes(String.fromCharCode(0))) {
    return { workspace: path.normalize(selected), source: 'study-area' as const };
  }
  try {
    const value = workspaceOverride?.();
    if (typeof value === 'string' && value.trim()) return { workspace: value.trim(), source: 'plugin-config' as const };
  } catch { /* 原生配置暂不可用，继续读安装配置 */ }
  const configured = stringField(file, 'workspace');
  if (configured) return { workspace: configured, source: 'installer-config' as const };
  return { workspace: defaultStudyWorkspace(), source: 'automatic' as const };
}

export function resolveWorkspace(file: string = configFile()): string {
  return workspaceSetting(file).workspace;
}

export type WorkspaceSource = ReturnType<typeof workspaceSetting>['source'] | '';

export function resolveWorkspaceSource(file: string = configFile()): WorkspaceSource {
  return workspaceSetting(file).source;
}

/** 引擎项目根（.learning 之外的那些源码）也在配置里，暂时只有诊断用得上。 */
export function resolveRoot(file: string = configFile()): string {
  return stringField(file, 'root');
}
