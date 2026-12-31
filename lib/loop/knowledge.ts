import { readLibrary } from '../library.ts';
import { LoopError } from './store.ts';
import { fuseRanks, readRetrievalConfig, retrievalTarget, vectorScores } from './retrieval.ts';
import type { RetrievalConfig } from './retrieval.ts';
import {
  buildKnowledgeIndex, excerptFrom, indexIsStale, indexSummary, keywordScore, queryTerms, readKnowledgeIndexState, searchKnowledgeIndex,
} from './knowledge-index.ts';
import type { BuildIndexHooks, IndexDocument, IndexSummary } from './knowledge-index.ts';
import { knowledgeSettingsFor, readKnowledgeRegistry } from './knowledge-bases.ts';
import type { ResolvedKnowledgeSettings } from './knowledge-bases.ts';

export function knowledgeLibrary(workspace: string) {
  return readLibrary({ workspace, isolateBrokenSubjects: true }).subjects
    .filter(subject => subject.nodes.some(node => node.lesson_md.trim()));
}

export interface KnowledgeSearchOptions {
  /** 传入已读好的向量配置；不传就现读一次（文件不在 = 没启用）。 */
  retrieval?: RetrievalConfig | null;
  /** 测试用：替换 embeddings 请求。 */
  embed?: { fetchImpl?: typeof fetch };
}

/** 界面上一张知识库卡片要的东西：篇数、块数、参数、索引状态。 */
export interface KnowledgeLibraryView {
  id: string;
  title: string;
  documents: number;
  chunks: number;
  engine: string;
  settings: ResolvedKnowledgeSettings;
  index: (IndexSummary & { stale: boolean }) | null;
}

/** 一个知识库里的「文档」：课节正文，或导入进来的那些 md/txt/pdf 取出来的正文。 */
export function knowledgeDocuments(workspace: string, libraryId: string): IndexDocument[] | null {
  const subject = knowledgeLibrary(workspace).find(item => item.slug === libraryId);
  if (!subject) return null;
  return subject.nodes
    .filter(node => String(node.lesson_md || '').trim())
    .map(node => ({
      id: String(node.id),
      title: String(node.title || node.id),
      source: String(node.lesson || ''),
      text: String(node.lesson_md || ''),
    }));
}

/** 卡片视图：篇数以课程文件为准（索引可能还没建、或建完又导入了新文档）。 */export function knowledgeLibraryViews(workspace: string, config: RetrievalConfig = readRetrievalConfig()): KnowledgeLibraryView[] {
  const target = retrievalTarget(config);
  return knowledgeLibrary(workspace).map(subject => {
    const settings = knowledgeSettingsFor(subject.slug, subject.name);
    const state = readKnowledgeIndexState(workspace, subject.slug);
    return {
      id: subject.slug,
      title: subject.name,
      documents: subject.nodes.filter(node => String(node.lesson_md || '').trim()).length,
      chunks: state ? state.index.chunks.length : 0,
      engine: settings.engine,
      settings,
      index: state
        ? {
          ...indexSummary(state.index, { version: state.meta.published, building: Boolean(state.meta.building) }),
          stale: indexIsStale(state.index, settings, target ? target.model : ''),
        }
        : null,
    };
  });
}

/**
 * 重建一个知识库的索引：切块 →（引擎是本机向量且有可用模型时）向量化 → 发布新版本。
 *
 * 引擎是「本地关键词」时不发任何网络请求；文档为 0 也照建（界面显示 0 块），
 * 把「还没导入」和「索引坏了」区分开。取消 / 失败都不会动已发布的版本。
 */
export async function rebuildKnowledgeIndex(
  workspace: string,
  libraryId: string,
  config: RetrievalConfig = readRetrievalConfig(),
  options: BuildIndexHooks = {},
) {
  const subject = knowledgeLibrary(workspace).find(item => item.slug === libraryId);
  if (!subject) throw new LoopError(404, 'knowledge-library', '当前学习区没有这个知识库。');
  const settings = knowledgeSettingsFor(libraryId, subject.name);
  const target = settings.engine === 'local-vector' ? retrievalTarget(config) : null;
  return buildKnowledgeIndex({
    workspace,
    libraryId,
    title: subject.name,
    documents: knowledgeDocuments(workspace, libraryId) || [],
    chunkSize: settings.chunkSize,
    chunkOverlap: settings.chunkOverlap,
    target,
    options,
  });
}

/**
 * 知识库检索：有索引就按**块**召回（关键词 + 向量融合）；没索引退回整篇关键词，
 * 启用了向量就按整篇语义相似度一起排序。
 *
 * 向量服务挂了不让检索整体失败——退回关键词结果，并在 `warning` 里说一句（界面翻成提示）。
 */
export async function searchKnowledge(workspace: string, libraryId: unknown, query: unknown, options: KnowledgeSearchOptions = {}) {
  if (typeof libraryId !== 'string' || typeof query !== 'string' || !query.trim() || query.length > 500) {
    throw new LoopError(400, 'knowledge-query', '请选择一个知识库，并输入 1–500 字的查询。');
  }
  const library = knowledgeLibrary(workspace).find(subject => subject.slug === libraryId);
  if (!library) {
    // 新建还没导入文档的库：登记表里有，课程读盘里还没有——照实回「0 条」，不当成库不存在。
    const registered = readKnowledgeRegistry().libraries.find(item => item.id === libraryId);
    if (!registered) throw new LoopError(404, 'knowledge-library', '当前学习区没有这个知识库。');
    return {
      library: { id: registered.id, title: registered.title },
      hits: [],
      mode: 'keyword' as const,
      warning: '',
      chunked: false,
    };
  }
  const config = options.retrieval === undefined ? readRetrievalConfig() : options.retrieval;
  const target = retrievalTarget(config);
  const settings = knowledgeSettingsFor(library.slug, library.name);
  const view = { library: { id: library.slug, title: library.name } };

  // 分块索引优先：命中的是「哪一段」，摘录从命中的那段给。
  // 重建期间 published 还指着旧版本，这里读到的就是旧版本——检索不会断。
  const state = readKnowledgeIndexState(workspace, library.slug);
  if (state && state.index.chunks.length) {
    const index = state.index;
    const result = await searchKnowledgeIndex(index, {
      workspace,
      query: query.trim(),
      topK: settings.topK,
      profile: settings.profile,
      vectorMultiplier: settings.vectorMultiplier,
      keywordMultiplier: settings.keywordMultiplier,
      rerank: settings.rerank,
      rerankTopK: settings.rerankTopK,
      target,
      options: options.embed || {},
    });
    return {
      ...view,
      hits: result.hits,
      mode: result.mode,
      warning: result.warning,
      chunked: true,
      index: {
        ...indexSummary(index, { version: state.meta.published, building: Boolean(state.meta.building) }),
        stale: indexIsStale(index, settings, target ? target.model : ''),
      },
    };
  }

  // 没索引：整篇关键词兜底（老的科目在没建索引前也照样能用）。
  const terms = queryTerms(query);
  const keywordHits = library.nodes.flatMap(node => {
    const text = String(node.lesson_md || '').slice(0, 120_000);
    if (!text.trim()) return [];
    const score = keywordScore(terms, String(node.title || ''), text);
    if (!score) return [];
    return [{
      score, title: node.title, source: node.lesson, subjectSlug: library.slug,
      nodeId: node.id, excerpt: excerptFrom(text, terms),
    }];
  });
  const fallback = {
    ...view,
    hits: keywordHits.slice().sort((a, b) => b.score - a.score).slice(0, settings.topK),
    mode: 'keyword' as 'keyword' | 'hybrid',
    warning: '',
    chunked: false,
  };
  // 引擎画像选了「只看向量」却没有可用模型：明说需要配置，不拿关键词结果冒充。
  if (settings.profile === 'vector' && !target) return { ...fallback, hits: [], warning: 'vector-required' };
  if (!target) return fallback;
  // 向量召回的文档 = 每个课节的标题 + 正文前 4000 字；够表达「这一节在讲什么」，
  // 又不会把整篇课件塞进一次 embeddings 请求。
  const docs = library.nodes
    .filter(node => String(node.lesson_md || '').trim())
    .map(node => ({ id: String(node.id), text: `${node.title}\n${String(node.lesson_md).slice(0, 4000)}` }));
  if (!docs.length) return { ...fallback, hits: [], warning: '' };
  try {
    const scores = await vectorScores(target, workspace, docs, query.trim(), options.embed || {});
    if (settings.profile === 'vector') {
      // 只按语义排：没有关键词分参与，命中项照样带摘录与出处。
      const byId = new Map(library.nodes.map(node => [String(node.id), node]));
      const ranked = [...scores.entries()]
        .filter(([, score]) => score > 0)
        .sort((a, b) => b[1] - a[1])
        .slice(0, settings.topK);
      return {
        ...fallback,
        mode: 'hybrid' as const,
        hits: ranked.flatMap(([nodeId, score]) => {
          const node = byId.get(nodeId);
          if (!node) return [];
          return [{
            score: 0, title: node.title, source: node.lesson, subjectSlug: library.slug,
            nodeId: node.id, excerpt: excerptFrom(String(node.lesson_md || ''), terms),
            vectorScore: Number(score.toFixed(4)), fusedScore: Number(score.toFixed(4)),
          }];
        }),
      };
    }
    const fused = fuseRanks(keywordHits, scores, hit => String(hit.nodeId), { limit: settings.topK });
    if (!fused.length) return { ...fallback, mode: 'hybrid' as const };
    return {
      ...fallback,
      mode: 'hybrid' as const,
      hits: fused.map(({ vectorScore, fusedScore, ...hit }) => ({ ...hit, vectorScore: Number(vectorScore.toFixed(4)), fusedScore: Number(fusedScore.toFixed(4)) })),
    };
  } catch {
    // hybrid 画像下向量挂了就退回关键词；vector 画像没有退路，只留下原因。
    return settings.profile === 'vector'
      ? { ...fallback, hits: [] as typeof fallback.hits, warning: 'vector-failed' }
      : { ...fallback, warning: 'vector-failed' };
  }
}
