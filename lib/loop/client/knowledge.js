/** 检索结果里的出处是课件文件名：完整路径太长，只留最后一段。 */
function knowledgeSourceName(source) {
  const parts = String(source || '').replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || '';
}

const KNOWLEDGE_TABS = ['libraries', 'video', 'engines'];
const KNOWLEDGE_LIMITS = { files: 20, fileBytes: 50 * 1024 * 1024 };
const KNOWLEDGE_TASK_TERMINAL = ['completed', 'failed', 'cancelled'];

/** 导入失败的原因码 → 字典里的说法；字典里没有就照实显示原因码。 */
function knowledgeReasonText(code) {
  const key = 'knowledge.import.reason.' + code;
  const text = loopT(key);
  return text === key ? String(code || '') : text;
}

function knowledgeIndexLine(item) {
  const index = item && item.index;
  if (!index) return loopT('knowledge.card.noIndex');
  const line = loopT('knowledge.index.meta', {
    version: index.version || 0,
    docs: index.documents,
    chunks: index.chunks,
    at: relativeText(index.builtAt),
    engine: index.model || loopT('knowledge.engine.local-keyword.name'),
  });
  return index.building ? line + ' · ' + loopT('knowledge.index.building') : line;
}

function knowledgeTaskPhase(task) {
  const key = 'knowledge.task.phase.' + String((task && task.phase) || 'queued');
  const text = loopT(key);
  return text === key ? loopT('knowledge.task.phase.queued') : text;
}

/** 进度行：阶段 · 正在处理哪个文件 · 已完成/总数。 */
function knowledgeTaskLine(task) {
  if (!task) return '';
  const parts = [knowledgeTaskPhase(task)];
  if (task.fileName) parts.push(task.fileName);
  if (task.total > 0) parts.push(task.current + '/' + task.total);
  return parts.join(' · ');
}

/** 终态任务的提示文案：导入说篇数，索引说篇数与块数，取消 / 失败照实说。 */
function knowledgeTaskNotice(task) {
  if (!task) return '';
  if (task.state === 'cancelled') return loopT('knowledge.task.cancelled');
  if (task.state === 'failed') return loopT('knowledge.task.failed', { reason: knowledgeReasonText(task.errorCode) });
  const skipped = task.skipped || [];
  if (task.kind === 'index') {
    const summary = task.indexSummary || {};
    return loopT('knowledge.index.done', { docs: summary.documents || 0, chunks: summary.chunks || 0 });
  }
  const done = loopT('knowledge.import.done', { n: (task.imported || []).length });
  return skipped.length
    ? done + ' ' + loopT('knowledge.import.skipped', { n: skipped.length, names: skipped.map(item => item.name + '（' + knowledgeReasonText(item.reason) + '）').join('、') })
    : done;
}

/** 一张知识库卡片：篇数 / 块数 / 引擎 / 索引状态，加「选它检索」「重建索引」。 */
function KnowledgeLibraryCard({ item, active, busy, onSelect, onReindex }) {
  const engineName = loopT('knowledge.engine.' + item.engine + '.name');
  return h('article', { className: 'loop-kn-card' + (active ? ' is-active' : '') },
    h('header', { className: 'loop-kn-card-head' },
      h('h3', null, item.title),
      h('span', { className: 'loop-pill ' + (active ? 'loop-pill-jade' : 'loop-pill-quiet') }, active ? loopT('knowledge.card.selected') : engineName)),
    h('p', { className: 'loop-kn-card-meta' },
      loopT('knowledge.card.documents', { n: item.documents }),
      h('span', { className: 'loop-kn-dot' }, '·'),
      loopT('knowledge.card.chunks', { n: item.chunks })),
    h('p', { className: 'loop-kn-card-index' + (item.index ? '' : ' is-empty') }, knowledgeIndexLine(item)),
    item.index && item.index.stale ? h('p', { className: 'loop-kn-card-stale' }, loopT('knowledge.card.stale')) : null,
    h('div', { className: 'loop-kn-card-acts' },
      h('button', {
        type: 'button', className: 'loop-btn loop-btn-sm loop-btn-secondary',
        disabled: busy, 'aria-pressed': active, 'aria-label': item.title + ' · ' + loopT('knowledge.card.select'), onClick: () => onSelect(item),
      }, active ? loopT('knowledge.card.picked') : loopT('knowledge.card.select')),
      h('button', {
        type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: busy,
        onClick: () => onReindex(item),
      }, loopT('knowledge.card.reindex'))));
}

/** 建库表单：新建（建目录）或关联已有（把一门课登记成知识库）。留空 = 跟随引擎设置。 */
function KnowledgeCreateForm({ data, busy, onCancel, onCreate, onLink }) {
  const defaults = (data && data.engineSettings) || (data && data.defaults) || { chunkSize: 512, chunkOverlap: 50, topK: 5 };
  const models = (data && data.retrieval && data.retrieval.models) || [];
  const engines = (data && data.engines) || [];
  const courses = (data && data.courses) || [];
  const [mode, setMode] = useState('new');
  const [title, setTitle] = useState('');
  const [linkId, setLinkId] = useState('');
  const [engine, setEngine] = useState('local-vector');
  const [chunkSize, setChunkSize] = useState('');
  const [chunkOverlap, setChunkOverlap] = useState('');
  const [topK, setTopK] = useState('');
  const [modelId, setModelId] = useState('');
  const canSubmit = !busy && (mode === 'new' ? Boolean(title.trim()) : Boolean(linkId));
  const submit = event => {
    event.preventDefault();
    if (!canSubmit) return;
    const fields = { engine, chunkSize, chunkOverlap, topK, modelId };
    if (mode === 'new') onCreate({ title: title.trim(), ...fields });
    else onLink({ id: linkId, ...fields });
  };
  return h('form', { className: 'loop-kn-form', onSubmit: submit },
    h('div', { className: 'loop-kn-form-head' },
      h('h3', null, loopT('knowledge.create.title')),
      h('div', { className: 'loop-kn-mode', role: 'group', 'aria-label': loopT('knowledge.create.modeAria') },
        ['new', 'link'].map(id => h('button', {
          key: id, type: 'button', 'aria-pressed': mode === id,
          className: 'loop-kn-mode-btn' + (mode === id ? ' is-active' : ''),
          onClick: () => setMode(id),
        }, loopT('knowledge.create.mode.' + id))))),
    h('p', { className: 'loop-kn-form-lead' }, mode === 'new' ? loopT('knowledge.create.leadNew') : loopT('knowledge.create.leadLink')),
    h('div', { className: 'loop-kn-form-grid' },
      mode === 'new'
        ? h('label', { className: 'loop-kn-field' },
          h('span', null, loopT('knowledge.create.titleLabel')),
          h('input', { autoFocus: true, value: title, maxLength: 60, disabled: busy, placeholder: loopT('knowledge.create.titlePh'), onChange: event => setTitle(event.target.value) }))
        : h('label', { className: 'loop-kn-field' },
          h('span', null, loopT('knowledge.create.courseLabel')),
          h('select', { className: 'loop-picker', value: linkId, disabled: busy, onChange: event => setLinkId(event.target.value) }, loopPickerFace(),
            h('option', { value: '' }, loopT('knowledge.create.coursePh')),
            courses.map(course => h('option', { key: course.id, value: course.id }, course.title + ' · ' + loopT('knowledge.card.documents', { n: course.documents }))))),
      h('label', { className: 'loop-kn-field' },
        h('span', null, loopT('knowledge.create.engineLabel')),
        h('select', { className: 'loop-picker', value: engine, disabled: busy, onChange: event => setEngine(event.target.value) }, loopPickerFace(),
          engines.map(item => h('option', {
            key: item.id, value: item.id, disabled: item.status === 'unavailable',
          }, loopT('knowledge.engine.' + item.id + '.name') + (item.status === 'unavailable' ? ' · ' + loopT('knowledge.engine.unavailable') : ''))))),
      h('label', { className: 'loop-kn-field' },
        h('span', null, loopT('knowledge.create.modelLabel')),
        h('select', { className: 'loop-picker', value: modelId, disabled: busy, onChange: event => setModelId(event.target.value) }, loopPickerFace(),
          h('option', { value: '' }, models.length ? loopT('knowledge.create.modelFollow') : loopT('knowledge.create.modelNone')),
          models.map(model => h('option', { key: model.id, value: model.id }, model.name || model.model)))),
      h('label', { className: 'loop-kn-field is-num' },
        h('span', null, loopT('knowledge.create.chunkSize')),
        h('input', {
          type: 'number', min: 64, max: 8192, step: 8, value: chunkSize, disabled: busy,
          placeholder: String(defaults.chunkSize), onChange: event => setChunkSize(event.target.value),
        })),
      h('label', { className: 'loop-kn-field is-num' },
        h('span', null, loopT('knowledge.create.chunkOverlap')),
        h('input', {
          type: 'number', min: 0, max: 4096, step: 10, value: chunkOverlap, disabled: busy,
          placeholder: String(defaults.chunkOverlap), onChange: event => setChunkOverlap(event.target.value),
        })),
      h('label', { className: 'loop-kn-field is-num' },
        h('span', null, loopT('knowledge.create.topK')),
        h('input', {
          type: 'number', min: 1, max: 50, step: 1, value: topK, disabled: busy,
          placeholder: String(defaults.topK), onChange: event => setTopK(event.target.value),
        }))),
    h('p', { className: 'loop-kn-form-hint' }, loopT('knowledge.create.hint')),
    h('div', { className: 'loop-kn-form-acts' },
      h('button', { type: 'submit', className: 'loop-btn loop-btn-primary', disabled: !canSubmit }, mode === 'new' ? loopT('knowledge.create.submitNew') : loopT('knowledge.create.submitLink')),
      h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: busy, onClick: onCancel }, loopT('knowledge.create.cancel'))));
}

/** 知识引擎页签：一条引擎一张卡，状态是服务端算出来的，未接入的照实标。 */
const KNOWLEDGE_ENGINE_KINDS = {
  'local-keyword': 'local', 'local-vector': 'local',
  'pageindex-cloud': 'cloud', 'graphrag': 'cloud', 'tencent-ima': 'cloud',
  'pageindex-oss': 'selfHosted', 'weknora': 'selfHosted', 'kiwix': 'selfHosted',
};
function knowledgeEngineKind(id) { return KNOWLEDGE_ENGINE_KINDS[id] || 'cloud'; }

function KnowledgeEngines({ engines, retrieval, onOpen }) {
  return h('section', { className: 'loop-kn-engines', 'aria-label': loopT('knowledge.engine.aria') },
    h('p', { className: 'loop-kn-engines-lead' }, loopT('knowledge.engine.lead')),
    h('div', { className: 'loop-kn-engine-grid' }, (engines || []).map(item => h('article', {
      key: item.id, className: 'loop-kn-engine is-' + item.status,
    },
      h('header', { className: 'loop-kn-engine-cardhead' },
        h('div', { className: 'loop-kn-engine-brand' },
          h(LoopBrandLogo, { id: item.id, size: 34 }),
          h('div', { className: 'loop-kn-engine-brandtext' },
            h('h3', null, loopT('knowledge.engine.' + item.id + '.name')),
            h('span', { className: 'loop-kn-engine-kind' }, loopT('knowledge.engine.category.' + knowledgeEngineKind(item.id))))),
        h('span', { className: 'loop-pill ' + (item.status === 'ready' ? 'loop-pill-jade' : 'loop-pill-quiet') }, loopT('knowledge.engine.' + item.status)),
      item.configured ? h('span', { className: 'loop-kn-engine-configured' }, loopT('knowledge.engine.configured')) : null),
      h('p', null, loopT('knowledge.engine.' + item.id + '.desc')),
      item.detail && item.detail !== 'not-connected' ? h('p', { className: 'loop-kn-engine-detail' }, item.detail) : null,
      h('div', { className: 'loop-kn-engine-acts' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-sm ' + (item.status === 'ready' ? 'loop-btn-primary' : 'loop-btn-secondary'), onClick: () => onOpen(item) },
          item.status === 'unavailable' ? loopT('knowledge.engine.setup') : loopT('knowledge.engine.configure')))))),
    h('p', { className: 'loop-kn-engines-hint' }, retrieval && retrieval.enabled ? loopT('knowledge.engine.vectorOn') : loopT('knowledge.engine.vectorOff')));
}

function knowledgeNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && String(value).trim() !== '' ? number : fallback;
}

/** 引擎详情页：环境要求 + 检索与分块（改检索参数下次查询生效，改分块下次重建生效）。 */
function KnowledgeEnginePage({ engine, settings, limits, busy, saving, onBack, onSave, onSaveConnection }) {
  const s = settings || {};
  const savedConnection = engine.connection || {};
  const [connection, setConnectionState] = useState({
    baseUrl: savedConnection.baseUrl || '', apiKey: '', model: savedConnection.model || '',
    knowledgeBaseId: savedConnection.knowledgeBaseId || '', pythonPath: savedConnection.pythonPath || '', zimPath: savedConnection.zimPath || '',
  });
  const bounded = limits || {};
  const [profile, setProfile] = useState(s.profile || 'hybrid');
  const [topK, setTopK] = useState(String(s.topK || 5));
  const [vectorMultiplier, setVectorMultiplier] = useState(String(s.vectorMultiplier || 2));
  const [keywordMultiplier, setKeywordMultiplier] = useState(String(s.keywordMultiplier || 2));
  const [rerank, setRerank] = useState(s.rerank || 'none');
  const [rerankTopK, setRerankTopK] = useState(String(s.rerankTopK || 50));
  const [chunkSize, setChunkSize] = useState(String(s.chunkSize || 512));
  const [chunkOverlap, setChunkOverlap] = useState(String(s.chunkOverlap || 50));
  const wired = engine.status !== 'unavailable';
  const connectionFields = ['pageindex-cloud', 'graphrag', 'tencent-ima', 'weknora', 'kiwix', 'pageindex-oss'].includes(engine.id);
  const setConnection = patch => setConnectionState(current => ({ ...current, ...patch }));
  const supports = engine.supports || [];
  const vector = supports.indexOf('hybrid') >= 0;
  const retrieval = supports.length > 0;
  const env = [];
  if (engine.requiresInstall) env.push(loopT('knowledge.engine.envInstall'));
  if (engine.requiresKey) env.push(loopT('knowledge.engine.envKey'));
  if (engine.setupRequired) env.push(loopT('knowledge.engine.envSetup'));
  if (!env.length) env.push(loopT('knowledge.engine.envNone'));
  const fieldsKey = 'knowledge.engine.fields.' + engine.id;
  const fieldsText = loopT(fieldsKey);
  const fields = !wired && fieldsText !== fieldsKey ? fieldsText : '';
  const submit = event => {
    event.preventDefault();
    if (saving) return;
    if (!wired && connectionFields) { onSaveConnection(connection); return; }
    if (!wired) return;
    onSave({
      profile,
      topK: knowledgeNumber(topK, 5),
      vectorMultiplier: knowledgeNumber(vectorMultiplier, 2),
      keywordMultiplier: knowledgeNumber(keywordMultiplier, 2),
      rerank,
      rerankTopK: knowledgeNumber(rerankTopK, 50),
      chunkSize: knowledgeNumber(chunkSize, 512),
      chunkOverlap: knowledgeNumber(chunkOverlap, 50),
    });
  };
  return h('form', { className: 'loop-kn-engine-page', onSubmit: submit },
    h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: onBack }, loopT('knowledge.engine.back')),
    h('header', { className: 'loop-kn-engine-head loop-kn-engine-pagehead' },
      h(LoopBrandLogo, { id: engine.id, size: 44 }),
      h('div', { className: 'loop-kn-engine-headcopy' },
        h('div', { className: 'loop-kn-engine-titleline' },
          h('h3', null, loopT('knowledge.engine.' + engine.id + '.name')),
          h('span', { className: 'loop-pill ' + (engine.status === 'ready' ? 'loop-pill-jade' : 'loop-pill-quiet') }, loopT('knowledge.engine.' + engine.status)),
          h('span', { className: 'loop-kn-engine-kind' }, loopT('knowledge.engine.category.' + knowledgeEngineKind(engine.id)))),
        h('p', null, loopT('knowledge.engine.' + engine.id + '.desc')))),
    !wired ? h('div', { className: 'loop-kn-engine-unavailable', role: 'note' },
      h('strong', null, loopT('knowledge.engine.unavailableTitle')),
      h('p', null, loopT('knowledge.engine.notConnectedHint')),
      h('p', null, loopT('knowledge.engine.unavailableHelp')))
      : h('p', { className: 'loop-kn-engine-note' }, loopT(engine.status === 'needs-config' ? 'knowledge.engine.needsConfigHelp' : 'knowledge.engine.readyHelp')),
    !wired && connectionFields ? h('section', { className: 'loop-kn-engine-section' },
      h('div', { className: 'loop-kn-engine-section-head' }, h('h4', null, loopT('knowledge.engine.connection'))),
      h('div', { className: 'loop-kn-form-grid' },
        h('label', { className: 'loop-kn-field' }, h('span', null, loopT('knowledge.engine.baseUrl')), h('input', { value: connection.baseUrl, disabled: saving, onChange: event => setConnection({ baseUrl: event.target.value }) })),
        h('label', { className: 'loop-kn-field' }, h('span', null, loopT('knowledge.engine.model')), h('input', { value: connection.model, disabled: saving, onChange: event => setConnection({ model: event.target.value }) })),
        h('label', { className: 'loop-kn-field' }, h('span', null, loopT('knowledge.engine.apiKey')), h('input', { type: 'password', placeholder: engine.connection?.hasKey ? loopT('knowledge.engine.keySaved') : '', value: connection.apiKey, disabled: saving, onChange: event => setConnection({ apiKey: event.target.value }) })),
        ['tencent-ima', 'weknora'].includes(engine.id) ? h('label', { className: 'loop-kn-field' }, h('span', null, loopT('knowledge.engine.knowledgeBaseId')), h('input', { value: connection.knowledgeBaseId, disabled: saving, onChange: event => setConnection({ knowledgeBaseId: event.target.value }) })) : null,
        engine.id === 'kiwix' ? h('label', { className: 'loop-kn-field' }, h('span', null, loopT('knowledge.engine.zimPath')), h('input', { value: connection.zimPath, disabled: saving, onChange: event => setConnection({ zimPath: event.target.value }) })) : null,
        ['pageindex-oss', 'graphrag'].includes(engine.id) ? h('label', { className: 'loop-kn-field' }, h('span', null, loopT('knowledge.engine.pythonPath')), h('input', { value: connection.pythonPath, disabled: saving, onChange: event => setConnection({ pythonPath: event.target.value }) })) : null),
      h('p', { className: 'loop-kn-form-hint' }, loopT('knowledge.engine.connectionHint')),
      h('div', { className: 'loop-kn-form-acts' }, h('button', { type: 'submit', className: 'loop-btn loop-btn-primary', disabled: saving }, saving ? loopT('knowledge.engine.saving') : loopT('knowledge.engine.saveConnection')))) : null,
    h('details', { className: 'loop-kn-engine-env', open: !wired ? true : undefined },
      h('summary', null, loopT('knowledge.engine.env') + (wired ? '' : ' · ' + loopT('knowledge.engine.envTitle'))),
      h('ul', null, env.map((line, index) => h('li', { key: index }, line))),
      fields ? h('div', { className: 'loop-kn-engine-fields' }, h('span', null, loopT('knowledge.engine.fields')), h('p', null, fields)) : null),
    wired ? h(React.Fragment, null,
    retrieval
      ? h('section', { className: 'loop-kn-engine-section' },
        h('div', { className: 'loop-kn-engine-section-head' },
          h('h4', null, loopT('knowledge.engine.retrieval')),
          h('span', { className: 'loop-kn-effect' }, loopT('knowledge.engine.effectQuery'))),
        vector
          ? h('div', { className: 'loop-kn-profiles' }, ['hybrid', 'vector'].map(id => h('button', {
            key: id, type: 'button', className: 'loop-kn-profile' + (profile === id ? ' is-active' : ''),
            'aria-pressed': profile === id, disabled: !wired || saving,
            onClick: () => setProfile(id),
          },
            h('strong', null, loopT('knowledge.engine.profile.' + id)),
            h('span', null, loopT('knowledge.engine.profile.' + id + '.desc')))))
          : h('p', { className: 'loop-kn-engine-note' }, loopT('knowledge.engine.keywordOnlyHint')),
        h('div', { className: 'loop-kn-form-grid' },
          h('label', { className: 'loop-kn-field is-num' },
            h('span', null, loopT('knowledge.engine.topK')),
            h('input', { type: 'number', min: 1, max: 50, value: topK, disabled: !wired || saving, onChange: event => setTopK(event.target.value) })),
          vector ? h('label', { className: 'loop-kn-field is-num' },
            h('span', null, loopT('knowledge.engine.vectorMultiplier')),
            h('input', { type: 'number', min: 1, max: 10, value: vectorMultiplier, disabled: !wired || saving, onChange: event => setVectorMultiplier(event.target.value) })) : null,
          h('label', { className: 'loop-kn-field is-num' },
            h('span', null, loopT('knowledge.engine.keywordMultiplier')),
            h('input', { type: 'number', min: 1, max: 10, value: keywordMultiplier, disabled: !wired || saving, onChange: event => setKeywordMultiplier(event.target.value) })),
          h('label', { className: 'loop-kn-field' },
            h('span', null, loopT('knowledge.engine.rerank')),
            h('select', { className: 'loop-picker', value: rerank, disabled: !wired || saving, onChange: event => setRerank(event.target.value) }, loopPickerFace(),
              ['none', 'keyword'].map(id => h('option', { key: id, value: id }, loopT('knowledge.engine.rerank.' + id))))),
          h('label', { className: 'loop-kn-field is-num' },
            h('span', null, loopT('knowledge.engine.rerankTopK')),
            h('input', { type: 'number', min: 1, max: 100, value: rerankTopK, disabled: !wired || saving, onChange: event => setRerankTopK(event.target.value) }))),
        h('p', { className: 'loop-kn-form-hint' }, loopT('knowledge.engine.rerankHint')))
      : null,
    h('section', { className: 'loop-kn-engine-section' },
      h('div', { className: 'loop-kn-engine-section-head' },
        h('h4', null, loopT('knowledge.engine.chunking')),
        h('span', { className: 'loop-kn-effect' }, loopT('knowledge.engine.effectRebuild'))),
      h('div', { className: 'loop-kn-form-grid' },
        h('label', { className: 'loop-kn-field is-num' },
          h('span', null, loopT('knowledge.engine.chunkSize')),
          h('input', { type: 'number', min: 64, max: 8192, step: 8, value: chunkSize, disabled: !wired || saving, onChange: event => setChunkSize(event.target.value) })),
        h('label', { className: 'loop-kn-field is-num' },
          h('span', null, loopT('knowledge.engine.chunkOverlap')),
          h('input', { type: 'number', min: 0, max: 4096, step: 10, value: chunkOverlap, disabled: !wired || saving, onChange: event => setChunkOverlap(event.target.value) }))),
      h('p', { className: 'loop-kn-form-hint' }, loopT('knowledge.engine.chunkHint')),
      vector ? h('div', { className: 'loop-kn-profiles' },
        h('div', { className: 'loop-kn-profile is-active is-static' },
          h('strong', null, loopT('knowledge.engine.vectorIndex.flat')),
          h('span', null, loopT('knowledge.engine.vectorIndex.flat.desc'))),
        h('div', { className: 'loop-kn-profile is-disabled' },
          h('strong', null, loopT('knowledge.engine.vectorIndex.hnsw'), h('em', null, loopT('knowledge.engine.unavailable'))),
          h('span', null, loopT('knowledge.engine.vectorIndex.hnsw.desc'))),
        h('p', { className: 'loop-kn-form-hint' }, loopT('knowledge.engine.vectorIndexHint'))) : null))
      : h('section', { className: 'loop-kn-engine-section is-preview' },
        h('div', { className: 'loop-kn-engine-section-head' }, h('h4', null, loopT('knowledge.engine.configPreview'))),
        h('p', { className: 'loop-kn-engine-note' }, loopT('knowledge.engine.configPreviewHint'))),
    wired ? h(React.Fragment, null,
      h('div', { className: 'loop-kn-form-acts' },
        h('button', { type: 'submit', className: 'loop-btn loop-btn-primary', disabled: !wired || saving }, saving ? loopT('knowledge.engine.saving') : loopT('knowledge.engine.save'))),
      h('p', { className: 'loop-kn-form-hint' }, h('span', null, loopT('knowledge.engine.limitsNote', {
        topK: (bounded.topK && bounded.topK.max) || 50,
        multiplier: (bounded.multiplier && bounded.multiplier.max) || 10,
        rerankTopK: (bounded.rerankTopK && bounded.rerankTopK.max) || 100,
      })))) : null);
}

function StudyKnowledge({ area, onOpenCourse, onOpenConversation, active = true, refreshSignal: revision = 0 }) {
  const refreshSignal = active ? revision : null;
  const currentVisit = useRef(0);
  const [tab, setTab] = useState('libraries');
  useEffect(() => () => { currentVisit.current++; }, [active, area, tab]);
  const [engineId, setEngineId] = useState('');
  const [data, setData] = useState(null);
  const [libraryId, setLibraryId] = useState('');
  const [query, setQuery] = useState('');
  const [question, setQuestion] = useState('');
  const [hits, setHits] = useState(null);
  const [note, setNote] = useState(null);
  // 一节课可能命中多个片段。按结果身份选择，而不是一次选中整节。
  const [picked, setPicked] = useState('');
  const queryRef = useRef(null);
  const questionRef = useRef(null);
  const fileRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [creating, setCreating] = useState(false);
  // 文件读取可能晚于选库。每个库仅显示、提交它自己的待导入文件。
  const [queues, setQueues] = useState({});
  const pending = queues[libraryId] || [];
  const clearPending = () => setQueues(all => ({ ...all, [libraryId]: [] }));
  // 导入 / 重建索引跑在服务端任务里：这里只存 task，按 800 ms 轮询直到终态。
  const [task, setTask] = useState(null);
  const request = async (op, extra) => {
    if (!active) return;
    const visit = currentVisit.current;
    setBusy(true);
    setError('');
    if (op === 'search') { setHits(null); setNote(null); setPicked(''); }
    try {
      // 列表刷新或检索不携带尚未提交的问题。
      const payload = op === 'list' ? { op, area } : { op, area, libraryId, query };
      if (extra && typeof extra === 'object') Object.assign(payload, extra);
      const result = await loopCall('knowledge', payload);
      if (op === 'list') {
        setData(result);
        // 刷新 / 切页回来时把还在跑的任务接上，进度条不用等下一次轮询才出现。
        if (!task && result && result.tasks && result.tasks.length) setTask(result.tasks[0]);
      } else if (op === 'search') {
        setHits(result.hits);
        // 服务端会说明这次有没有用上向量召回；失败时只是退回关键词，不挡住结果。
        setNote(result.mode === 'hybrid'
          ? { text: loopT('knowledge.vector'), tone: 'ok' }
          : result.warning === 'vector-required' ? { text: loopT('knowledge.warning.vectorRequired'), tone: 'warn' }
            : result.warning === 'vector-failed' ? { text: loopT('knowledge.vectorFailed'), tone: 'warn' } : null);
      } else if ((op === 'ask' || op === 'practice') && result?.sessionId && visit === currentVisit.current) {
        await onOpenConversation(result.sessionId);
      }
      return result;
    } catch (failure) { setError(errorText(failure)); return null; }
    finally { setBusy(false); }
  };
  // 顶栏刷新：只重读书架列表，不清检索结果或输入
  useEffect(() => { void request('list'); }, [refreshSignal]);
  // 长任务轮询：到终态就提示结果并重读书架（篇数、块数、索引版本都会变）。
  useEffect(() => {
    if (!active || !task || !task.id || KNOWLEDGE_TASK_TERMINAL.indexOf(task.state) >= 0) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const result = await loopCall('knowledge', { op: 'task', taskId: task.id });
          if (!alive || !result || !result.task) return;
          if (KNOWLEDGE_TASK_TERMINAL.indexOf(result.task.state) >= 0) {
            setNotice(knowledgeTaskNotice(result.task));
            const next = await loopCall('knowledge', { op: 'list' });
            if (alive) setData(next);
          }
          if (alive) setTask(result.task);
        } catch (failure) {
          // 任务记录读不到了（插件重启过）：照实说这句，让人重新发起，不假装还在跑。
          if (!alive) return;
          const lost = { ...task, state: 'failed', errorCode: 'task-lost' };
          setTask(lost);
          setNotice(knowledgeTaskNotice(lost));
        }
      })();
    }, 800);
    return () => { alive = false; clearTimeout(timer); };
  }, [task, active]);
  const libraries = (data && data.libraries) || [];
  const engines = (data && data.engines) || [];
  const library = libraries.find(item => item.id === libraryId) || null;
  const engine = engines.find(item => item.id === engineId) || null;
  const canSearch = Boolean(library && query.trim() && !busy);
  const hasHits = Boolean(library && hits && hits.length);
  const canAsk = canSearch && hasHits && !busy && typeof onOpenConversation === 'function';
  const pickedHit = (hits || []).find(hit => (hit.chunkId || hit.nodeId) === picked) || null;
  const chooseLibrary = id => {
    if (id === libraryId) return;
    setLibraryId(id); setHits(null); setPicked(''); setNote(null);
  };
  const scopePrefix = hit => {
    const source = knowledgeSourceName(hit.source);
    return source
      ? loopT('knowledge.scopeWithSource', { title: hit.title, source })
      : loopT('knowledge.scope', { title: hit.title });
  };
  // 用户输入一个字都不改，限定只加在发出去的这一份里。
  const scopedQuestion = text => (pickedHit ? scopePrefix(pickedHit) + '\n' + text : text);
  const pick = hit => {
    const key = hit.chunkId || hit.nodeId;
    const next = picked === key ? '' : key;
    setPicked(next);
    if (next && questionRef.current && typeof questionRef.current.focus === 'function') questionRef.current.focus();
  };
  const askText = () => question.trim();
  const practiceText = () => question.trim() || loopT('knowledge.practiceDefault');

  // 改数据（建库 / 重建索引 / 导入 / 引擎设置）之后统一重读一次列表，卡片上的篇数、块数与过期标记都跟着走。
  const mutate = async (task) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const message = await task();
      if (message) setNotice(message);
      const next = await loopCall('knowledge', { op: 'list' });
      setData(next);
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  };
  // 长任务：请求只登记任务拿 taskId，进度与结果都靠轮询 task。
  const startTask = async (payload) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await loopCall('knowledge', payload);
      if (result && result.task) setTask(result.task);
      else if (result && result.taskId) setTask({ id: result.taskId, state: 'queued', phase: 'queued', current: 0, total: 0 });
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  };
  const cancelTask = () => {
    if (!task || !task.id) return;
    void (async () => {
      try {
        const result = await loopCall('knowledge', { op: 'task-cancel', taskId: task.id });
        if (result && result.task) setTask(result.task);
      } catch (failure) { setError(errorText(failure)); }
    })();
  };
  const createLibrary = payload => mutate(async () => {
    const result = await loopCall('knowledge', { op: 'create', ...payload });
    setCreating(false);
    chooseLibrary(result.id);
    return loopT('knowledge.create.created', { title: result.title });
  });
  const linkLibrary = payload => mutate(async () => {
    const result = await loopCall('knowledge', { op: 'link', ...payload });
    setCreating(false);
    chooseLibrary(result.id);
    return loopT('knowledge.create.linked', { title: result.title });
  });
  const reindex = item => { void startTask({ op: 'index', libraryId: item.id }); };
  const saveEngine = patch => mutate(async () => {
    await loopCall('knowledge', { op: 'engine-settings', settings: patch });
    return loopT('knowledge.engine.saved');
  });
  const pickFiles = async event => {
    const chosen = Array.from((event.target && event.target.files) || []).slice(0, KNOWLEDGE_LIMITS.files);
    if (event.target) event.target.value = '';
    if (!chosen.length) return;
    const accepted = [];
    const rejected = [];
    for (const file of chosen) {
      if (!/\.(md|markdown|txt|pdf)$/i.test(file.name)) { rejected.push({ name: file.name, code: 'file-type' }); continue; }
      if (file.size > KNOWLEDGE_LIMITS.fileBytes) { rejected.push({ name: file.name, code: 'file-too-large' }); continue; }
      try { accepted.push(await knowledgeReadFile(file)); } catch { rejected.push({ name: file.name, code: 'file-unreadable' }); }
    }
    if (accepted.length) setQueues(all => ({ ...all, [libraryId]: (all[libraryId] || []).concat(accepted).slice(0, KNOWLEDGE_LIMITS.files) }));
    setNotice(rejected.length
      ? loopT('knowledge.import.skipped', { n: rejected.length, names: rejected.map(item => item.name + '（' + knowledgeReasonText(item.code) + '）').join('、') })
      : '');
  };
  const importFiles = () => {
    if (!library) { setError(loopT('knowledge.needLibrary')); return; }
    if (!pending.length) { setNotice(loopT('knowledge.import.empty')); return; }
    void (async () => {
      setBusy(true);
      setError('');
      setNotice('');
      try {
        const result = await loopCall('knowledge', { op: 'import', libraryId: library.id, files: pending });
        clearPending();
        if (result && result.task) setTask(result.task);
      } catch (failure) { setError(errorText(failure)); }
      finally { setBusy(false); }
    })();
  };

  return h('section', { className: 'loop-knowledge', 'aria-label': loopT('knowledge.aria'), 'aria-busy': busy },
    h('header', { className: 'loop-kn-head' },
      h('div', { className: 'loop-kn-heading' },
        h('h2', null, loopT('knowledge.aria')),
        h('p', { className: 'loop-kn-lead' }, loopT('knowledge.lead'))),
      h('div', { className: 'loop-kn-tabs', role: 'group', 'aria-label': loopT('knowledge.tabsAria') },
        KNOWLEDGE_TABS.map(id => h('button', {
          key: id, type: 'button', 'aria-pressed': tab === id,
          className: 'loop-kn-tab' + (tab === id ? ' is-active' : ''),
          onClick: () => { setTab(id); setEngineId(''); },
        }, loopT('knowledge.tab.' + id), id === 'libraries' && libraries.length ? h('em', null, String(libraries.length)) : null)))),
    notice ? h(InlineNotice, { tone: 'ok' }, notice) : null,
    error ? h('p', { className: 'loop-kn-error', role: 'alert' }, error) : null,
    busy ? h('p', { className: 'loop-kn-status', role: 'status' }, loopT('knowledge.busy')) : null,
    tab === 'engines'
      ? (engine
        ? h(KnowledgeEnginePage, {
          engine,
          settings: data && data.engineSettings,
          limits: data && data.limits,
          busy,
          saving: busy,
          onBack: () => setEngineId(''),
          onSave: saveEngine,
          onSaveConnection: patch => mutate(async () => {
            await loopCall('knowledge', { op: 'engine-connection', engineId: engine.id, connection: patch });
            return loopT('knowledge.engine.connectionSaved');
          }),
        })
        : h(KnowledgeEngines, { engines, retrieval: data && data.retrieval, onOpen: item => setEngineId(item.id) }))
      : tab === 'video'
        ? h(KnowledgeVideo, {
          libraries, libraryId, busy, area,
          onPickLibrary: chooseLibrary,
          onTask: setTask,
          onImported: library => { setTab('libraries'); setNotice(loopT('knowledge.video.imported', { title: library.title })); },
          onNeedLibrary: () => { setTab('libraries'); setCreating(true); },
        })
        : h('div', { className: 'loop-kn-body' },
        h('div', { className: 'loop-kn-toolbar' },
          h('h3', null, loopT('knowledge.courseLabel')),
          libraries.length ? h('button', { type: 'button', className: 'loop-btn loop-btn-sm loop-btn-secondary', disabled: busy, 'aria-expanded': creating, onClick: () => setCreating(open => !open) },
            h(Icon, { name: 'plus', size: 16 }), loopT('knowledge.create.open')) : null,
          h('button', {
            type: 'button', className: 'loop-icon-btn', disabled: busy,
            title: loopT('knowledge.reload'), 'aria-label': loopT('knowledge.reload'),
            onClick: () => request('list'),
          }, h(Icon, { name: 'refresh', size: 16 }))),
        creating ? h(KnowledgeCreateForm, { data, busy, onCancel: () => setCreating(false), onCreate: createLibrary, onLink: linkLibrary }) : null,
        task ? h('div', {
          className: 'loop-kn-task' + (KNOWLEDGE_TASK_TERMINAL.indexOf(task.state) >= 0 ? ' is-done' : ''),
          role: 'status', 'aria-live': 'polite',
        },
          h('div', { className: 'loop-kn-task-head' },
            h('strong', null, task.kind === 'index' ? loopT('knowledge.task.kind.index') : loopT('knowledge.task.kind.import')),
            task.libraryTitle ? h('span', { className: 'loop-pill loop-pill-quiet' }, task.libraryTitle) : null,
            KNOWLEDGE_TASK_TERMINAL.indexOf(task.state) >= 0 ? null : h('button', {
              type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm',
              disabled: Boolean(task.cancelRequested), onClick: cancelTask,
            }, task.cancelRequested ? loopT('knowledge.task.cancelling') : loopT('knowledge.task.cancel'))),
          h('p', { className: 'loop-kn-task-line' }, knowledgeTaskLine(task)),
          task.total > 0 ? h('div', { className: 'loop-kn-task-bar', 'aria-hidden': 'true' },
            h('span', { style: { width: Math.min(100, Math.round((task.current / task.total) * 100)) + '%' } })) : null)
          : null,
        libraries.length ? h('form', {
          className: 'loop-kn-search', role: 'search', 'aria-label': loopT('knowledge.search'),
          onSubmit: event => { event.preventDefault(); if (canSearch) void request('search'); },
        },
        h('label', { className: 'loop-kn-field' }, h('span', null, loopT('knowledge.courseLabel')),
          h('select', { className: 'loop-picker loop-library-select', value: library?.id || '', disabled: busy,
            'aria-label': loopT('knowledge.courseLabel'), title: library?.title, onChange: event => chooseLibrary(event.target.value) },
            loopPickerFace(),
            h('option', { value: '', disabled: true, hidden: true }, loopT('knowledge.selectPlaceholder')),
            libraries.map(item => {
              const count = Number.isInteger(item.documents) ? loopT('knowledge.card.documents', { n: item.documents }) : '';
              return h('option', { key: item.id, value: item.id, title: item.title,
                'data-meta': count || undefined, 'aria-label': count ? item.title + ' · ' + count : item.title }, item.title);
            }))),
        h('label', { className: 'loop-kn-field is-grow' },
          h('span', null, loopT('knowledge.queryLabel')),
          h('input', {
            ref: queryRef, type: 'search', value: query, maxLength: 500, disabled: busy,
            placeholder: loopT('knowledge.queryPlaceholder'),
            onChange: event => { setQuery(event.target.value); setHits(null); setNote(null); },
          })),
        h('button', { type: 'submit', className: 'loop-btn loop-btn-primary', disabled: !canSearch }, loopT('knowledge.search')))
          : data && !creating && !error && h('div', { className: 'loop-kn-empty-wrap loop-empty-panel', role: 'status' },
            h('span', { className: 'loop-empty-panel-icon', 'aria-hidden': 'true' }, h(Icon, { name: 'network', size: 22 })),
            h('p', { className: 'loop-kn-empty loop-empty-panel-title' }, loopT('knowledge.empty')),
            h('p', { className: 'loop-kn-status loop-empty-panel-note' }, loopT('knowledge.emptyHint')),
            h('div', { className: 'loop-empty-panel-actions' },
              h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-xl', disabled: busy, onClick: () => setCreating(true) },
                h(Icon, { name: 'plus', size: 17 }), loopT('knowledge.create.open')))),
        !library || hits === null ? null : h('section', { className: 'loop-kn-results', 'aria-label': loopT('knowledge.results') },
          h('div', { className: 'loop-kn-results-head', role: 'status' },
            h('h3', null, loopT('knowledge.results')),
            h('span', { className: 'loop-pill loop-pill-quiet' }, loopT('knowledge.resultsCount', { n: hits.length })),
            note ? h('span', { className: 'loop-pill ' + (note.tone === 'ok' ? 'loop-pill-jade' : 'loop-pill-quiet') }, note.text) : null),
          hits.length
            ? h('ul', { className: 'loop-kn-hits' }, hits.map(hit => h('li', {
              key: hit.chunkId || hit.nodeId,
              className: 'loop-kn-hit' + (pickedHit === hit ? ' is-picked' : ''),
            },
              h('div', { className: 'loop-kn-hit-head' },
                h('h4', null, hit.title),
                knowledgeSourceName(hit.source)
                  ? h('span', { className: 'loop-kn-hit-source', title: String(hit.source) }, knowledgeSourceName(hit.source))
                  : null,
                Number.isFinite(hit.vectorScore) && hit.vectorScore > 0
                  ? h('span', { className: 'loop-pill loop-pill-quiet' }, loopT('knowledge.semantic', { n: Math.round(hit.vectorScore * 100) }))
                  : null),
              h('p', { className: 'loop-kn-hit-excerpt' }, knowledgePlainText(hit.excerpt)),
              h('div', { className: 'loop-kn-hit-acts' },
                h('button', {
                  type: 'button',
                  className: 'loop-btn loop-btn-sm ' + (pickedHit === hit ? 'loop-btn-primary' : 'loop-btn-secondary'),
                  'aria-pressed': pickedHit === hit,
                  onClick: () => pick(hit),
                }, pickedHit === hit ? loopT('knowledge.picked') : loopT('knowledge.pick')),
                typeof onOpenCourse === 'function'
                  ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => onOpenCourse(hit) }, loopT('knowledge.openCourse'))
                  : null))))
            : h('div', { className: 'loop-kn-empty-wrap' },
              h('p', { className: 'loop-kn-empty' }, loopT('knowledge.noHits')),
              h('p', { className: 'loop-kn-status' }, loopT('knowledge.noHitsHint')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text', onClick: () => { setQuery(''); setHits(null); queryRef.current?.focus(); } }, loopT('note.clearSearch')))),
        hasHits && h('section', { className: 'loop-kn-ask' },
          h('div', { className: 'loop-kn-ask-head' },
            h('h3', null, loopT('knowledge.askTitle')),
            library ? h('span', { className: 'loop-pill loop-pill-quiet' }, library.title) : null,
            pickedHit ? h('span', { className: 'loop-pill loop-pill-jade', title: loopT('knowledge.scopeHint') }, loopT('knowledge.scopeUsed', { title: pickedHit.title })) : null,
            pickedHit ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => setPicked('') }, loopT('knowledge.scopeReset')) : null,
            h('p', null, loopT('knowledge.askLead'))),
          h('textarea', {
            className: 'loop-kn-question', value: question, maxLength: 2000,
            disabled: busy,
            ref: questionRef,
            placeholder: loopT('knowledge.questionPlaceholder'),
            'aria-label': loopT('knowledge.questionLabel'),
            onChange: event => setQuestion(event.target.value),
            onKeyDown: event => {
              if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return;
              event.preventDefault();
              if (canAsk && askText()) void request('ask', { question: scopedQuestion(askText()) });
            },
          }),
          h('div', { className: 'loop-kn-ask-acts' },
            h('button', {
              type: 'button', className: 'loop-btn loop-btn-primary',
              title: loopT('knowledge.askShortcut'),
              disabled: !canAsk || !askText(), onClick: () => request('ask', { question: scopedQuestion(askText()) }),
            }, loopT('knowledge.ask')),
            h('button', {
              type: 'button', className: 'loop-btn loop-btn-secondary',
              disabled: !canAsk, onClick: () => request('practice', { question: scopedQuestion(practiceText()) }),
            }, loopT('knowledge.practice')))),
        library && h('section', { className: 'loop-kn-import' },
          h('div', { className: 'loop-kn-import-head' },
            h('h3', null, loopT('knowledge.import.title')),
            h('span', { className: 'loop-pill loop-pill-quiet' }, library.title)),
          h('p', { className: 'loop-kn-import-lead' }, loopT('knowledge.import.lead')),
          h('div', { className: 'loop-kn-import-acts' },
            h('input', {
              type: 'file', multiple: true, accept: '.md,.markdown,.txt,.pdf',
              ref: fileRef, className: 'loop-kn-file', 'aria-label': loopT('knowledge.import.pick'),
              onChange: event => { void pickFiles(event); },
            }),
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: busy, onClick: () => fileRef.current?.click() }, loopT('knowledge.import.pick')),
            pending.length > 0 && h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: busy, onClick: importFiles }, loopT('knowledge.import.submit')),
            pending.length > 0 && h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: busy, onClick: clearPending }, loopT('knowledge.import.clear'))),
          pending.length > 0 && h('ul', { className: 'loop-kn-files' }, pending.map((file, index) => h('li', { key: file.name + index }, file.name)))),
        libraries.length > 0 && h('div', { className: 'loop-kn-cards' }, libraries.map(item => h(KnowledgeLibraryCard, {
          key: item.id, item, active: item.id === libraryId, busy,
          onSelect: card => { chooseLibrary(card.id); queryRef.current?.focus(); },
          onReindex: reindex,
        })))));
}

/** 选文件 → base64：服务端只收 JSON，浏览器这边负责把二进制读成 data URL 的后半段。 */
function knowledgeReadFile(file) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader !== 'function') { reject(new Error(loopT('knowledge.import.unreadable'))); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(loopT('knowledge.import.unreadable')));
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve({ name: file.name, data: comma >= 0 ? result.slice(comma + 1) : '' });
    };
    reader.readAsDataURL(file);
  });
}

/* ── 视频学习工作台：播放、字幕跟随、重点与导入 ─────────────────────── */

/** 秒 → MM:SS；没有时间轴时返回空串，界面据此隐藏时间戳。 */
function knowledgeClock(seconds) {
  if (seconds === null || seconds === undefined || seconds === '') return '';
  const total = Math.round(Number(seconds));
  if (!Number.isFinite(total)) return '';
  const safe = Math.max(0, total);
  return String(Math.floor(safe / 60)).padStart(2, '0') + ':' + String(safe % 60).padStart(2, '0');
}

/** 时间戳能点回原片：YouTube 与 B 站各自的时间参数都在 URL 上。 */
function knowledgeVideoLink(provider, id, at, part) {
  if (!id) return '';
  const stamp = at === null || at === undefined ? '' : String(at);
  if (provider === 'bilibili') return 'https://www.bilibili.com/video/' + id + '?p=' + (part || 1) + (stamp ? '&t=' + stamp : '');
  return 'https://youtu.be/' + id + (stamp ? '?t=' + stamp : '');
}

function knowledgeVideoPage(provider, id, part) {
  if (!id) return '';
  return provider === 'bilibili'
    ? 'https://www.bilibili.com/video/' + id + '?p=' + (part || 1)
    : 'https://www.youtube.com/watch?v=' + id;
}

/** 内联播放器：跳转时换一次地址（YouTube 认 start、B 站播放器认 t），不加载第三方脚本。 */
function knowledgeVideoEmbed(provider, id, part, at) {
  if (!id) return '';
  const second = Math.max(0, Math.round(Number(at) || 0));
  if (provider === 'bilibili') return 'https://player.bilibili.com/player.html?bvid=' + id + '&page=' + (part || 1) + '&autoplay=0&t=' + second;
  return 'https://www.youtube.com/embed/' + id + '?rel=0&modestbranding=1' + (second ? '&start=' + second : '');
}

/** 直链媒体走原生 <video>：能真正逐句跟随；YouTube / B 站页链接仍然用嵌入播放器。 */
function knowledgeMediaUrl(value) {
  const url = String(value == null ? '' : value).trim();
  return /^https?:\/\/\S+\.(?:mp4|m4v|webm|ogv|mov|mp3|m4a|wav|ogg|flac|aac)(?:[?#]\S*)?$/i.test(url) ? url : '';
}

/** 章节点：停顿 45 秒或累计 5 分钟就切一章，用该处原句当标题，不猜语义。 */
function knowledgeVideoChapters(segments) {
  const out = [];
  for (let index = 0; index < segments.length; index++) {
    const at = segments[index].at;
    if (at === null || at === undefined) continue;
    const last = out[out.length - 1];
    if (!last) { out.push({ at, index }); continue; }
    const previous = segments[index - 1];
    const gap = previous && previous.at !== null && previous.at !== undefined ? at - previous.at : 0;
    if (gap >= 45 || at - last.at >= 300) out.push({ at, index });
  }
  return out;
}

/** 命中的摘要是纯文本渲染的：把 Markdown 链接折回标签，免得检索结果里露出 `[00:12](...)`。 */
function knowledgePlainText(text) {
  return String(text == null ? '' : text)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/^\s*#+\s*/gm, '');
}

/** 没有视频标题时用「视频文字稿 · id」兜底：同一视频重复导入照着标题更新，不会长出第二篇。 */
function knowledgeVideoTitle(doc, fallback) {
  const title = String((doc && doc.title) || '').trim();
  if (title) return title;
  const id = String((doc && doc.id) || '').trim();
  return id ? loopT('knowledge.video.docTitle') + ' · ' + id : (fallback || loopT('knowledge.video.docTitle'));
}

/** 导入用的 Markdown：来源、重点、章节、逐句时间戳——离开工作台后仍能顺着时间回看。 */
function knowledgeVideoDocument(result) {
  const marked = new Set(result.marked || []);
  const segments = result.segments || [];
  const source = result.url || knowledgeVideoPage(result.provider, result.id, result.part);
  const line = segment => {
    const stamp = knowledgeClock(segment.at);
    const link = knowledgeVideoLink(result.provider, result.id, segment.at, result.part);
    return (link ? '[' + (stamp || '00:00') + '](' + link + ')' : stamp) + ' ' + segment.text;
  };
  const lines = ['# ' + knowledgeVideoTitle(result), ''];
  if (source) lines.push('> ' + loopT('knowledge.video.docSource', { url: source }), '');
  const points = segments.map((segment, index) => ({ segment, index })).filter(item => marked.has(item.index));
  if (points.length) {
    lines.push('## ' + loopT('knowledge.video.markedTitle'), '');
    for (const item of points) lines.push('- ' + line(item.segment));
    lines.push('');
  }
  const chapters = knowledgeVideoChapters(segments);
  if (chapters.length > 1) {
    lines.push('## ' + loopT('knowledge.video.chapters'), '');
    for (const chapter of chapters) lines.push('- ' + line(segments[chapter.index]));
    lines.push('');
  }
  lines.push('## ' + loopT('knowledge.video.transcript'), '');
  for (const segment of segments) lines.push(line(segment), '');
  return lines.join('\n').trim() + '\n';
}

/** 服务端只收 base64，这里把 UTF-8 文本转过去（分块，避免 fromCharCode 参数溢出）。 */
function knowledgeBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

function knowledgeSubtitleText(file) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader !== 'function') { reject(new Error(loopT('knowledge.import.unreadable'))); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(loopT('knowledge.import.unreadable')));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsText(file);
  });
}

/* 工作台皮肤：CSS 预算已被占满，这里用内联样式保持零增量的样式表体积。
   两栏靠 flex-wrap 自然折行，窄屏就是上下排布。 */
const LOOP_VIDEO_SKIN = {
  board: { display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' },
  pane: { flex: '1 1 420px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10, padding: 14, border: '0.5px solid var(--dsw-alias-border-l3)', borderRadius: 12, background: 'var(--loop-surface)' },
  player: { width: '100%', aspectRatio: '16 / 9', border: 0, borderRadius: 8, background: '#000', display: 'block' },
  stage: { display: 'flex', flexDirection: 'column', gap: 8 },
  chips: { display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 },
  list: { display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 420, overflowY: 'auto', margin: 0, padding: 2, listStyle: 'none' },
  bar: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  caption: { minHeight: 44, padding: '10px 12px', borderRadius: 8, background: 'var(--loop-ground)', color: 'var(--loop-ink)', fontSize: 13, lineHeight: '20px' },
  mute: { color: 'var(--loop-muted)', fontSize: 12, lineHeight: '18px' },
};

// 稳定的本地索引，不把字幕原文、媒体地址或临时 blob URL 写进存储键。
function knowledgeVideoId(doc) {
  const media = doc.fileInfo || doc.media || doc.title || '';
  const input = JSON.stringify([doc.provider, doc.id || media, doc.part || 1,
    doc.segments.map(segment => [segment.at, segment.text])]);
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    a = Math.imul(a ^ code, 16777619);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return [a, b].map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
}

function KnowledgeVideo({ libraries, libraryId, busy, area, onPickLibrary, onTask, onImported, onNeedLibrary }) {
  const [target, setTarget] = useState(libraryId || (libraries[0] && libraries[0].id) || '');
  const [link, setLink] = useState('');
  const [text, setText] = useState('');
  const [doc, setDoc] = useState(null);
  const [marks, setMarks] = useState([]);
  const [current, setCurrent] = useState(-1);
  const [query, setQuery] = useState('');
  const [onlyMarks, setOnlyMarks] = useState(false);
  const [pasting, setPasting] = useState(true);
  const library = libraries.find(item => item.id === target);
  const [seek, setSeek] = useState(0);
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mediaRef = useRef(null);
  const rowRefs = useRef({});
  const fileRef = useRef(null);
  const mediaFileRef = useRef(null);
  const disabled = Boolean(working) || Boolean(busy);
  const media = (doc && doc.media) || '';
  const segments = (doc && doc.segments) || [];
  const timed = segments.some(segment => segment.at !== null && segment.at !== undefined);
  const videoId = useMemo(() => doc && doc.segments.length ? knowledgeVideoId(doc) : '', [doc]);
  const markKey = videoId ? 'deepstudy-video-marks:' + 'v2:' + JSON.stringify([area || '', videoId]) : '';
  const fail = failure => setError(errorText(failure));
  // 选中库可能来自「知识库」页签：跟着它走，但不覆盖用户在本页的手动选择。
  useEffect(() => { if (libraryId) setTarget(value => value || libraryId); }, [libraryId]);
  // 旧键缺少分集与字幕版本，不能安全归属；保留原值，不自动套用。
  React.useLayoutEffect(() => {
    if (!markKey) { setMarks([]); return; }
    try {
      const saved = JSON.parse(window.localStorage.getItem(markKey) || '[]');
      setMarks(Array.isArray(saved) ? saved.filter(index => Number.isInteger(index)) : []);
    } catch { setMarks([]); }
  }, [markKey]);
  // 本地文件是 objectURL，换片或离开页面必须回收，否则整段视频的内存不会释放。
  useEffect(() => () => { if (media.startsWith('blob:')) URL.revokeObjectURL(media); }, [media]);
  // 播放时把当前句滚进视野，省掉手动找位置。
  useEffect(() => {
    const row = rowRefs.current[current];
    if (!row || query || onlyMarks) return;
    const list = row.parentElement;
    const bounds = list.getBoundingClientRect();
    const line = row.getBoundingClientRect();
    if (line.top < bounds.top) list.scrollTop += line.top - bounds.top;
    else if (line.bottom > bounds.bottom) list.scrollTop += line.bottom - bounds.bottom;
  }, [current]);
  const toggleMark = index => {
    const dropping = marks.includes(index);
    const next = dropping ? marks.filter(item => item !== index) : [...marks, index];
    setMarks(next);
    try { if (markKey) window.localStorage.setItem(markKey, JSON.stringify(next)); } catch { /* 存不下就只留内存态 */ }
    // 取消最后一条重点后自动退出过滤，否则列表会空着、看着像卡住了。
    if (dropping && !next.length) setOnlyMarks(false);
  };
  const seekTo = (index, at) => {
    setCurrent(index);
    if (media && mediaRef.current) {
      if (at !== null && at !== undefined) mediaRef.current.currentTime = Number(at) || 0;
      const playing = mediaRef.current.play && mediaRef.current.play();
      if (playing && playing.catch) playing.catch(() => { /* 用户没交互时浏览器会拒绝自动播放 */ });
      return;
    }
    if (at !== null && at !== undefined && doc && doc.id) setSeek(Number(at) || 0);
  };
  const follow = () => {
    const element = mediaRef.current;
    if (!element || !segments.length) return;
    const time = Number(element.currentTime) || 0;
    let index = -1;
    for (let at = 0; at < segments.length; at++) {
      const stamp = segments[at].at;
      if (stamp === null || stamp === undefined) continue;
      if (stamp <= time + 0.4) index = at; else break;
    }
    if (index !== current) setCurrent(index);
  };
  const openDoc = next => { setDoc(next); setPasting(false); setCurrent(-1); setSeek(0); setQuery(''); setOnlyMarks(false); };
  const fetchLink = async () => {
    const value = link.trim();
    if (!value) { setError(loopT('knowledge.video.needLink')); return; }
    setWorking('resolve'); setError(''); setNotice('');
    // 直链媒体不必解析，直接当本地播放源。
    const direct = knowledgeMediaUrl(value);
    if (direct) {
      openDoc({ title: '', provider: 'local', id: '', part: 1, media: direct, segments: [] });
      setNotice(loopT('knowledge.video.mediaReady'));
      setWorking('');
      return;
    }
    let identity;
    try { identity = await loopCall('video', { op: 'resolve', url: value }); }
    catch (failure) { fail(failure); setWorking(''); return; }
    // 先把播放器立起来：没有字幕也能先看片。
    openDoc({ title: '', provider: identity.provider, id: identity.id, part: identity.part, media: '', segments: [] });
    setWorking('parse');
    try {
      const result = await loopCall('video', { op: 'transcript', url: value });
      openDoc({
        title: result.title || '',
        provider: result.provider || identity.provider,
        id: result.id || identity.id,
        part: result.part || identity.part || 1,
        media: '',
        segments: result.segments || [],
      });
    } catch (failure) { fail(failure); }
    finally { setWorking(''); }
  };
  const parseText = async (payload, title = '') => {
    setWorking('parse'); setError(''); setNotice('');
    try {
      const result = await loopCall('video', { op: 'transcript', text: payload });
      const source = doc && (doc.media || doc.id) ? doc : { title, provider: 'local', id: '', part: 1, media: '' };
      openDoc({ ...source, segments: result.segments || [] });
      if (source.id) setSeek(seek);
    } catch (failure) { fail(failure); }
    finally { setWorking(''); }
  };
  const parseInput = () => {    if (!text.trim()) { setError(loopT('knowledge.video.needText')); return; }
    void parseText(text);
  };
  const pickSubtitle = async event => {
    const file = event.target.files && event.target.files[0];
    if (event.target) event.target.value = '';
    if (!file) return;
    try { const body = await knowledgeSubtitleText(file); setText(body); void parseText(body, file.name.replace(/\.[^.]+$/, '')); }
    catch (failure) { fail(failure); }
  };
  const pickMedia = event => {
    const file = event.target.files && event.target.files[0];
    if (event.target) event.target.value = '';
    if (!file) return;
    if (!/^(video|audio)\//.test(file.type)) { setError(loopT('knowledge.video.mediaUnsupported')); return; }
    // 已经解析好的字幕要跟着换进来的片子走：只替换播放源，不清空逐句列表。
    openDoc({
      title: file.name.replace(/\.[^.]+$/, ''), provider: 'local', id: '', part: 1,
      media: URL.createObjectURL(file), fileInfo: [file.name, file.size, file.lastModified], segments,
    });
    setError(''); setNotice(loopT('knowledge.video.mediaReady'));
  };
  const markdown = () => knowledgeVideoDocument({ ...(doc || {}), url: knowledgeVideoPage(doc && doc.provider, doc && doc.id, doc && doc.part), marked: marks });
  const copyMarkdown = async () => {
    if (!doc) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(markdown());
      else throw new Error('clipboard');
      setNotice(loopT('knowledge.video.copied')); setError('');
    } catch { fail(new Error(loopT('knowledge.video.copyFailed'))); }
  };
  const downloadMarkdown = () => {
    if (!doc) return;
    const title = knowledgeVideoTitle(doc, target).replace(/[\\/:*?"<>|]/g, '-');
    const url = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = title + '.md';
    document.body.append(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const importDoc = async () => {
    if (!doc) { setError(loopT('knowledge.video.needText')); return; }
    if (!library) { setError(loopT('knowledge.video.needLibrary')); return; }
    setWorking('import'); setError(''); setNotice('');
    try {
      // 沿用上传协议；专用文件名让导入端只更新同一份文字稿。
      const result = await loopCall('knowledge', {
        op: 'import', libraryId: library.id,
        files: [{ name: 'deepstudy-video-' + videoId + '.md', data: knowledgeBase64(markdown()) }],
      });
      if (result && result.task) onTask(result.task);
      onPickLibrary(library.id);
      if (typeof onImported === 'function') onImported(library);
    } catch (failure) { fail(failure); }
    finally { setWorking(''); }
  };
  const chapters = useMemo(() => knowledgeVideoChapters(segments), [doc]);
  const lower = query.trim().toLowerCase();
  const marked = useMemo(() => new Set(marks), [marks]);
  const visible = useMemo(() => segments
    .map((segment, index) => ({ segment, index }))
    .filter(({ segment, index }) => (!onlyMarks || marked.has(index)) && (!lower || segment.text.toLowerCase().includes(lower))),
    [segments, onlyMarks, marked, lower]);
  const filtering = onlyMarks || Boolean(lower);
  const embed = doc && doc.id && !media ? knowledgeVideoEmbed(doc.provider, doc.id, doc.part, seek) : '';
  const page = doc ? knowledgeVideoPage(doc.provider, doc.id, doc.part) : '';
  const rowStyle = active => ({
    display: 'flex', alignItems: 'flex-start', gap: 8, padding: '6px 8px', borderRadius: 8,
    border: '0.5px solid ' + (active ? 'var(--loop-accent)' : 'transparent'),
    background: active ? 'var(--loop-accent-soft)' : 'transparent',
  });
  const seekStyle = { flex: 1, minWidth: 0, display: 'flex', alignItems: 'flex-start', gap: 8, padding: 0, border: 0, background: 'transparent', color: 'var(--loop-ink)', font: 'inherit', fontSize: 13, lineHeight: '20px', textAlign: 'left', cursor: 'pointer' };
  const stampStyle = { flex: '0 0 auto', color: 'var(--loop-accent)', fontFamily: 'var(--loop-mono)', fontSize: 11, lineHeight: '20px' };
  // Esc 先退「只看重点」再清检索词：两个过滤都能只靠键盘退掉，不必去点小按钮。
  const onKeyDown = event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || (!onlyMarks && !query)) return;
    event.preventDefault();
    event.stopPropagation();
    if (onlyMarks) setOnlyMarks(false);
    else setQuery('');
  };
  return h('div', { className: 'loop-kn-body', onKeyDown },
    h('section', { className: 'loop-kn-import' },
      h('div', { className: 'loop-kn-import-head' },
        h('h3', null, loopT('knowledge.video.title')),
        h('span', { className: 'loop-pill loop-pill-quiet' }, loopT('knowledge.video.badge'))),
      h('p', { className: 'loop-kn-import-lead' }, loopT('knowledge.video.lead')),
      h('div', { style: LOOP_VIDEO_SKIN.bar },
        h('label', { className: 'loop-kn-field', style: { flex: '0 1 200px' } },
          h('span', null, loopT('knowledge.courseLabel')),
          h('select', {
            className: 'loop-picker', value: target, disabled,
            'aria-label': loopT('knowledge.courseLabel'), onChange: event => setTarget(event.target.value),
          },
            loopPickerFace(),
            !libraries.length ? h('option', { value: '' }, loopT('knowledge.video.noLibrary')) : null,
            libraries.map(item => h('option', { key: item.id, value: item.id }, item.title)))),
        h('label', { className: 'loop-kn-field is-grow', style: { flex: '1 1 240px' } },
          h('span', null, loopT('knowledge.video.linkLabel')),
          h('input', {
            type: 'url', value: link, maxLength: 300, disabled,
            placeholder: loopT('knowledge.video.linkPh'),
            onChange: event => setLink(event.target.value),
            onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); void fetchLink(); } },
          }))),
      h('div', { style: LOOP_VIDEO_SKIN.bar },
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled, onClick: fetchLink },
          working === 'resolve' || working === 'parse' ? loopT('knowledge.video.fetching') : loopT('knowledge.video.fetch')),
        h('input', {
          type: 'file', accept: 'video/*,audio/*', ref: mediaFileRef, className: 'loop-kn-file',
          'aria-label': loopT('knowledge.video.localVideo'), onChange: pickMedia,
        }),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled, onClick: () => mediaFileRef.current?.click() },
          loopT('knowledge.video.localVideo')),
        h('button', {
          type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm',
          'aria-expanded': pasting, onClick: () => setPasting(value => !value),
        }, loopT(pasting ? 'knowledge.video.hideCaptions' : 'knowledge.video.addCaptions')),
        !libraries.length && typeof onNeedLibrary === 'function'
          ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: onNeedLibrary }, loopT('knowledge.video.createFirst'))
          : null),
      pasting ? h('p', { style: LOOP_VIDEO_SKIN.mute }, loopT('knowledge.video.pasteHint')) : null,
      pasting ? h('textarea', {
        className: 'loop-kn-question', value: text, maxLength: 400000, disabled,
        placeholder: loopT('knowledge.video.pastePh'), 'aria-label': loopT('knowledge.video.pasteLabel'),
        onChange: event => setText(event.target.value),
      }) : null,
      pasting ? h('div', { style: LOOP_VIDEO_SKIN.bar },
        h('input', {
          type: 'file', accept: '.srt,.vtt,.txt,.md', ref: fileRef, className: 'loop-kn-file',
          'aria-label': loopT('knowledge.video.file'), onChange: pickSubtitle,
        }),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled, onClick: () => fileRef.current?.click() },
          loopT('knowledge.video.file')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled, onClick: parseInput },
          loopT('knowledge.video.parse')),
        text ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled, onClick: () => setText('') }, loopT('knowledge.import.clear')) : null) : null,
      error ? h('p', { className: 'loop-kn-error', role: 'alert' }, error) : null,
      notice ? h('p', { className: 'loop-kn-status', role: 'status' }, notice) : null,
      !doc ? h('p', { style: LOOP_VIDEO_SKIN.mute }, loopT('knowledge.video.idle')) : null),
    doc ? h('section', { className: 'loop-kn-import', 'aria-label': loopT('knowledge.video.workbench') },
      h('div', { className: 'loop-kn-import-head' },
        h('h3', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, knowledgeVideoTitle(doc, loopT('knowledge.video.docTitle'))),
        segments.length ? h('span', { className: 'loop-pill ' + (timed ? 'loop-pill-jade' : 'loop-pill-quiet') }, timed ? loopT('knowledge.video.badge') : loopT('knowledge.video.untimedBadge')) : null,
        page ? h('a', { className: 'loop-btn loop-btn-text loop-btn-sm', href: page, target: '_blank', rel: 'noreferrer' }, loopT('knowledge.video.openSource')) : null,
        h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => { setDoc(null); setNotice(''); setError(''); } }, loopT('knowledge.video.close'))),
      h('div', { style: LOOP_VIDEO_SKIN.board },
        h('div', { style: LOOP_VIDEO_SKIN.pane },
          h('div', { style: LOOP_VIDEO_SKIN.stage },
            media
              ? h('video', {
                src: media, controls: true, ref: mediaRef, onTimeUpdate: follow,
                style: LOOP_VIDEO_SKIN.player, 'aria-label': loopT('knowledge.video.player'),
              })
              : embed
                ? h('iframe', {
                  key: embed, src: embed, title: loopT('knowledge.video.player'), allowFullScreen: true,
                  allow: 'accelerometer; encrypted-media; picture-in-picture; fullscreen',
                  referrerPolicy: 'no-referrer', style: LOOP_VIDEO_SKIN.player,
                })
                : h('div', { style: { ...LOOP_VIDEO_SKIN.player, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, color: '#cfd3dc', fontSize: 12, lineHeight: '18px', textAlign: 'center' } }, loopT('knowledge.video.noPlayer')),
            // 台下字幕：当前句跟播放走，看片时不用来回扫右侧列表。
            segments.length
              ? h('div', { style: LOOP_VIDEO_SKIN.caption, 'aria-live': 'polite' },
                current >= 0 && segments[current]
                  ? h('span', null,
                    h('em', { style: { marginRight: 8, fontStyle: 'normal', color: 'var(--loop-accent)', fontFamily: 'var(--loop-mono)', fontSize: 11 } }, knowledgeClock(segments[current].at)),
                    segments[current].text)
                  : h('span', { style: LOOP_VIDEO_SKIN.mute }, loopT('knowledge.video.captionIdle')))
              : null),
          chapters.length > 1
            ? h('div', null,
              h('p', { style: LOOP_VIDEO_SKIN.mute }, loopT('knowledge.video.chapters')),
              h('div', { style: LOOP_VIDEO_SKIN.chips },
                chapters.map(chapter => h('button', {
                  key: chapter.at, type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm',
                  style: { flex: '0 0 auto', whiteSpace: 'nowrap' },
                  onClick: () => seekTo(chapter.index, chapter.at),
                }, knowledgeClock(chapter.at) + ' ' + segments[chapter.index].text.slice(0, 18)))))
            : null,
          segments.length ? h('p', { style: LOOP_VIDEO_SKIN.mute }, loopT(!timed ? 'knowledge.video.untimedHint' : media ? 'knowledge.video.syncHint' : 'knowledge.video.seekHint')) : null),
        h('div', { style: LOOP_VIDEO_SKIN.pane },
          h('div', { style: LOOP_VIDEO_SKIN.bar },
            h('h3', { style: { margin: 0, flex: '1 1 auto', color: 'var(--loop-ink)', fontSize: 14, lineHeight: '22px', fontWeight: 500 } }, loopT('knowledge.video.transcript')),
            h('span', { className: 'loop-pill loop-pill-quiet', role: 'status' }, loopT('knowledge.video.count', { n: filtering ? visible.length + ' / ' + segments.length : segments.length }))),
          !segments.length ? h('p', { style: LOOP_VIDEO_SKIN.mute, role: 'status' },
            loopT(working === 'parse' ? 'knowledge.video.fetching' : 'knowledge.video.noCaptions')) : h(React.Fragment, null,
          h('div', { style: LOOP_VIDEO_SKIN.bar },
            h('input', {
              type: 'search', value: query, maxLength: 80, 'aria-label': loopT('knowledge.video.searchLabel'),
              placeholder: loopT('knowledge.video.searchPh'), onChange: event => setQuery(event.target.value),
              style: { flex: '1 1 160px', height: 30, minHeight: 30, padding: '0 10px', border: '0.5px solid var(--dsw-alias-border-l4)', borderRadius: 8, background: 'var(--loop-ground)', color: 'var(--loop-ink)', font: 'inherit', fontSize: 13 },
            }),
            h('button', {
              type: 'button', 'aria-pressed': onlyMarks, disabled: !onlyMarks && !marks.length,
              className: 'loop-btn loop-btn-sm ' + (onlyMarks ? 'loop-btn-primary' : 'loop-btn-secondary'),
              title: onlyMarks ? loopT('knowledge.video.marksEsc') : '',
              onClick: () => setOnlyMarks(value => !value),
            }, loopT('knowledge.video.marksOnly', { n: marks.length }))),
          visible.length
            ? h('ul', { style: LOOP_VIDEO_SKIN.list, 'aria-label': loopT('knowledge.video.transcript') },
              visible.map(item => {
                const active = item.index === current;
                return h('li', { key: item.index, ref: node => { rowRefs.current[item.index] = node; }, style: rowStyle(active) },
                  h('button', {
                    type: 'button', style: seekStyle,
                    disabled: item.segment.at === null || item.segment.at === undefined,
                    'aria-current': active ? 'true' : undefined,
                    onClick: () => seekTo(item.index, item.segment.at),
                  },
                    h('span', { style: stampStyle }, knowledgeClock(item.segment.at) || '··'),
                    h('span', { style: { minWidth: 0 } }, item.segment.text)),
                  h('button', {
                    type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm',
                    'aria-pressed': marked.has(item.index),
                    'aria-label': loopT(marked.has(item.index) ? 'knowledge.video.unmark' : 'knowledge.video.mark'),
                    title: loopT(marked.has(item.index) ? 'knowledge.video.unmark' : 'knowledge.video.mark'),
                    onClick: () => toggleMark(item.index),
                  }, marked.has(item.index) ? '★' : '☆'));
              }))
            : h('p', { style: LOOP_VIDEO_SKIN.mute }, query.trim() ? loopT('knowledge.video.noMatch') : loopT('knowledge.video.marksEmpty')),
          filtering ? h('div', { style: LOOP_VIDEO_SKIN.bar },
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm',
              onClick: () => { setOnlyMarks(false); setQuery(''); } }, loopT('knowledge.video.showAll')),
            h('span', { style: LOOP_VIDEO_SKIN.mute }, loopT(onlyMarks ? 'knowledge.video.marksEsc' : 'knowledge.video.searchEsc')))
            : segments.length ? h('p', { style: LOOP_VIDEO_SKIN.mute }, loopT('knowledge.video.keyboardHint')) : null,
          h('div', { style: LOOP_VIDEO_SKIN.bar },
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled, onClick: copyMarkdown }, loopT('knowledge.video.copy')),
            h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled, onClick: downloadMarkdown }, loopT('knowledge.video.download')),
            library ? h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled, onClick: importDoc },
              working === 'import' ? loopT('knowledge.video.importing') : loopT('knowledge.video.import', { title: library.title })) : null),
          h('p', { style: LOOP_VIDEO_SKIN.mute }, loopT(library ? 'knowledge.video.importHint' : 'knowledge.video.needLibrary')))))) : null,
    h(KnowledgeVideoSource, { disabled }));
}


/** 视频源只影响自动取字幕：原生 YouTube 读公开字幕轨，自托管 Invidious 走自己的后端。 */
function KnowledgeVideoSource({ disabled }) {
  const [shown, setShown] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [form, setForm] = useState({ provider: 'youtube', invidiousApiUrl: '', invidiousBrowserUrl: '', transcriptAdapter: 'youtube-transcript-api' });
  useEffect(() => {
    if (!shown) return undefined;
    let cancelled = false;
    setLoading(true); setError('');
    loopCall('video', { op: 'get' })
      .then(data => { if (!cancelled) apply(data); })
      .catch(failure => { if (!cancelled) setError(errorText(failure)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [shown]);
  const apply = data => setForm({
    provider: (data && data.provider) || 'youtube',
    invidiousApiUrl: (data && data.invidiousApiUrl) || '',
    invidiousBrowserUrl: (data && data.invidiousBrowserUrl) || '',
    transcriptAdapter: (data && data.transcriptAdapter) || 'youtube-transcript-api',
  });
  const update = patch => setForm(current => ({ ...current, ...patch }));
  const locked = disabled || loading || Boolean(busy);
  const save = async (op) => {
    setBusy(op); setError(''); setNotice('');
    try {
      const result = await loopCall('video', { op, ...form });
      if (op === 'save') { apply(result); setNotice(loopT('settings.video.saved')); }
      else setNotice(result.note ? loopT('settings.video.testOkNative') : loopT('settings.video.testOk', { ms: result.ms }));
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(''); }
  };
  const providerRow = (id, title, desc) => h('div', { key: id, className: 'loop-retrieval-row' },
    h('div', { className: 'loop-retrieval-row-main' },
      h('p', { className: 'loop-retrieval-name' }, title),
      h('p', { className: 'loop-retrieval-meta' }, desc)),
    h('div', { className: 'loop-retrieval-row-side' },
      form.provider === id
        ? h('span', { className: 'loop-retrieval-badge' }, loopT('settings.video.currentBadge'))
        : h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', disabled: locked, onClick: () => update({ provider: id }) }, loopT('settings.video.useThis'))));
  return h('section', { className: 'loop-kn-import', 'aria-label': loopT('knowledge.videoSource.title') },
    h('button', {
      type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', 'aria-expanded': shown,
      onClick: () => setShown(open => !open),
    }, loopT('knowledge.videoSource.title'), ' · ', form.provider === 'youtube' ? loopT('settings.video.youtube') : loopT('settings.video.invidious')),
    shown ? h('div', null,
      h('p', { className: 'loop-kn-import-lead' }, loopT('knowledge.videoSource.lead')),
      h('div', { className: 'loop-retrieval-list' },
        providerRow('youtube', loopT('settings.video.youtube'), loopT('settings.video.youtubeDesc')),
        providerRow('invidious', loopT('settings.video.invidious'), loopT('settings.video.invidiousDesc'))),
      form.provider === 'invidious' ? h('div', { className: 'loop-profile-form' },
        h('label', { className: 'loop-profile-field loop-profile-field-wide' }, h('span', null, loopT('settings.video.invidiousApiUrl')),
          h('input', { type: 'text', value: form.invidiousApiUrl, disabled: locked, placeholder: loopT('settings.video.invidiousApiUrlPh'), maxLength: 300, onChange: event => update({ invidiousApiUrl: event.target.value }) })),
        h('label', { className: 'loop-profile-field loop-profile-field-wide' }, h('span', null, loopT('settings.video.invidiousBrowserUrl')),
          h('input', { type: 'text', value: form.invidiousBrowserUrl, disabled: locked, placeholder: loopT('settings.video.invidiousBrowserUrlPh'), maxLength: 300, onChange: event => update({ invidiousBrowserUrl: event.target.value }) }))) : null,
      h('div', { className: 'loop-inline-actions' },
        form.provider === 'invidious' ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: locked, onClick: () => save('test') }, busy === 'test' ? loopT('settings.video.testing') : loopT('settings.video.test')) : null,
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: locked, onClick: () => save('save') }, busy === 'save' ? loopT('settings.video.saving') : loopT('settings.video.save'))),
      error ? h('p', { className: 'loop-kn-error', role: 'alert' }, error) : null,
      notice ? h('p', { className: 'loop-kn-status', role: 'status' }, notice) : null) : null);
}
