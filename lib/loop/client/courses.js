const LOOP_QUIZ_SENTINEL = '§§LOOP_QUIZ_BLOCK§§';

/* 课程页续读：按学习区记住上次打开的课节，重开看板或刷新 DSH 后回到原处。
   只写浏览器偏好，不写服务端，也不改课程进度。 */
const COURSE_POS_KEY = 'coursePos';
const COURSE_POS_LIMIT = 8;
function coursePosKey(area) {
  return typeof loopComparePath === 'function' ? loopComparePath(area) : String(area || '');
}
function coursePosRead(area) {
  const key = coursePosKey(area);
  if (!key) return null;
  const map = readPrefs()[COURSE_POS_KEY];
  const saved = map && typeof map === 'object' ? map[key] : null;
  if (!saved || typeof saved !== 'object') return null;
  if (typeof saved.subjectSlug !== 'string' || !saved.subjectSlug || typeof saved.nodeId !== 'string' || !saved.nodeId) return null;
  return { subjectSlug: saved.subjectSlug, nodeId: saved.nodeId, at: Number(saved.at) || 0 };
}
function coursePosWrite(area, subjectSlug, nodeId) {
  const key = coursePosKey(area);
  if (!key || !subjectSlug || !nodeId) return;
  const map = readPrefs()[COURSE_POS_KEY];
  const next = map && typeof map === 'object' && !Array.isArray(map) ? { ...map } : {};
  next[key] = { subjectSlug: String(subjectSlug), nodeId: String(nodeId), at: Date.now() };
  const keys = Object.keys(next).sort((a, b) => (Number(next[b]?.at) || 0) - (Number(next[a]?.at) || 0));
  for (const extra of keys.slice(COURSE_POS_LIMIT)) delete next[extra];
  writePrefs({ [COURSE_POS_KEY]: next });
}

function plainValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(plainValue).filter(Boolean).join(loopT('common.listSep'));
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.markdown === 'string') return value.markdown;
    if (typeof value.title === 'string') return value.title;
    if (typeof value.name === 'string') return value.name;
    try { return JSON.stringify(value); } catch { return ''; }
  }
  return '';
}

/* Tiptap 写端：文本里 & < > 编成实体、ASCII 标点前加反斜杠。读端先把反斜杠转义
   保护为私用区单字符哨兵（避开 * ] [ 等定界符），输出文本 token 时才解一次实体；
   行内代码/围栏代码保持字面。安全字面 <br>/<br /> 与双空格硬换行标记变成真实换行。 */
function isInlinePunctuation(ch) {
  const code = ch.charCodeAt(0);
  return (code >= 0x21 && code <= 0x2f) || (code >= 0x3a && code <= 0x40) || (code >= 0x5b && code <= 0x60) || (code >= 0x7b && code <= 0x7e);
}

function protectInlineEscapes(source) {
  const text = String(source ?? '');
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1 && text.slice(i + 1, close).indexOf('\n') === -1) {
        out += text.slice(i, close + 1);
        i = close + 1;
        continue;
      }
    }
    if (ch === '\\' && i + 1 < text.length && isInlinePunctuation(text[i + 1])) {
      out += String.fromCharCode(0xe100 + text.charCodeAt(i + 1));
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function restoreInlineEscapes(value) {
  return String(value ?? '').replace(/[\uE121-\uE17E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xe100));
}

function decodeInlineEntities(value) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return String(value ?? '').replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g, (whole, dec, hex, name) => {
    if (dec !== undefined) {
      const code = Number(dec);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (hex !== undefined) {
      const code = parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return named[name] || whole;
  });
}

function LessonPicture({ children, item, onAsk, focus }) {
  const { src, alt } = children.props;
  const [useBackup, setUseBackup] = useState(false);
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const backup = item?.backup;
  const active = useBackup ? backup : src;
  const original = item?.original || (/^https?:/.test(src) ? src : '');
  function link(url, label) {
    return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, label);
  }
  function onError() {
    if (backup && !useBackup) setUseBackup(true);
    else setFailed(true);
  }
  return h('span', { className: 'loop-picture' },
    failed ? h('span', { role: 'status' }, alt, ' · ', loopT('pictures.failed'), ' ',
      h('button', { type: 'button', className: 'loop-btn loop-btn-sm',
        onClick: () => { setFailed(false); setUseBackup(false); }
      }, loopT('pictures.retry')))
      : h('button', { type: 'button', className: 'loop-picture-open',
        'aria-label': loopT('pictures.plus') + ' ' + alt, onClick: () => setOpen(true) },
        React.cloneElement(children, { key: active, src: active, onError })),
    item ? h('strong', null, alt) : null,
    original ? h('small', null,
      item ? link(item.source, item.provider || 'Wikimedia Commons') : loopT('pictures.source') + ' · ',
      item ? ' · ' : '', link(original, loopT('pictures.original')),
      item?.credit ? h('span', { title: item.credit }, item.credit) : null) : null,
    open ? h(PictureViewer, { src: active, alt, original, onAsk, focus, close: () => setOpen(false) }) : null);
}

function renderInlineProtected(text, keyPrefix, allowRemoteImages = true, atoms) {
  const pattern = /(\uE001\d+\uE002|`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|~~[^~\n]+~~|<u>[^<\n]+<\/u>|==[^=\n]+==|!\[[^\]\n]*\]\((?:https?:\/\/|data:image\/(?:png|jpeg|webp);base64,)[^\s)]+\)|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)|<[bB][rR]\s*\/?>|\uE000|[\uE121-\uE17E])/g;
  const nested = (value, key) => renderInlineProtected(value, key, allowRemoteImages, atoms);
  const out = [];
  let last = 0;
  let match;
  let n = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(decodeInlineEntities(text.slice(last, match.index)));
    const token = match[0];
    const key = keyPrefix + '-i' + (n++);
    if (token[0] === '\uE001') out.push(atoms?.get(token) ?? token);
    else if (token === '\uE000') out.push(h('br', { key }));
    else if (token.length === 1 && token.charCodeAt(0) >= 0xe121 && token.charCodeAt(0) <= 0xe17e) out.push(String.fromCharCode(token.charCodeAt(0) - 0xe100));
    else if (/^<[bB][rR]\s*\/?>$/.test(token)) out.push(h('br', { key }));
    else if (token.startsWith('`')) out.push(h('code', { key, className: 'loop-md-code-inline' }, token.slice(1, -1)));
    else if (token.startsWith('**') || token.startsWith('__')) out.push(h('strong', { key }, nested(token.slice(2, -2), key)));
    else if (token.startsWith('~~')) out.push(h('del', { key }, nested(token.slice(2, -2), key)));
    else if (token.startsWith('<u>')) out.push(h('u', { key }, nested(token.slice(3, -4), key)));
    else if (token.startsWith('==')) out.push(h('mark', { key, className: 'loop-md-mark' }, nested(token.slice(2, -2), key)));
    else if (token.startsWith('*')) out.push(h('em', { key }, nested(token.slice(1, -1), key)));
    else if (token.startsWith('![')) {
      const image = /^!\[([^\]]*)\]\(((?:https?:\/\/|data:image\/(?:png|jpeg|webp);base64,)[^\s)]+)\)$/.exec(token);
      const alt = image ? (restoreInlineEscapes(decodeInlineEntities(image[1])) || loopT('course.markdown.imageAlt')) : '';
      const src = image ? restoreInlineEscapes(image[2]) : '';
      const inline = /^data:image\//i.test(src);
      if (image && allowRemoteImages === false && !inline) {
        // 笔记只读回退不自动加载外链图片：只给可明确点击的外部链接，并禁止发送 Referer。
        // 笔记库内图片（data URL）本来就随数据域一起读入，不算远程资源，照常渲染。
        out.push(h('a', { key, href: src, target: '_blank', rel: 'noopener noreferrer', referrerPolicy: 'no-referrer' }, alt));
      }
      else if (image) out.push(h(LessonPicture, { key: inline ? key : key + src },
        h('img', { className: 'loop-md-image', src, alt, loading: 'lazy', referrerPolicy: 'no-referrer' })));
      else out.push(token);
    }
    else {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (m) out.push(h('a', { key, href: restoreInlineEscapes(m[2]), target: '_blank', rel: 'noopener noreferrer' }, nested(m[1], key)));
      else out.push(token);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push(decodeInlineEntities(text.slice(last)));
  return out;
}

function lessonFormula({ raw, tex, display }, key) {
  return h('span', { key, className: display ? 'loop-equation' : 'loop-equation-inline',
    'data-raw': raw,
    ref: el => {
      if (!el || el.dataset.formula === raw) return;
      el.dataset.formula = raw;
      try {
        if (tex.length > 2048) throw Error();
        lessonKatex().render(tex, el, { displayMode:display, output:'mathml', trust:false,
          throwOnError:true, maxExpand:200, maxSize:8, strict:'error' });
      } catch { el.textContent = raw; }
    } }, raw);
}

// A at the origin, B directly above A, load at horizontal offset L.
function momentDiagram(lines) {
  const raw = lines.join(' ').trim().split(/\s+/);
  if (raw.length !== 3 || !raw.every(n => /^\d{1,4}(?:\.\d{1,2})?$/.test(n) && Number(n)>0)) return null;
  const [height, length, load] = raw.map(Number);
  const moment = length * load;
  const fmt = n => Number(n.toPrecision(5)).toString();
  function panel(left) {
    const color = left ? '#16845c' : '#d84238';
    const x = left ? 12 : 190;
    const sign = left ? 1 : -1;
    const line = (x1,y1,x2,y2,stroke) => h('line',{x1,y1,x2,y2,stroke,strokeWidth:4});
    const label = (x,y,text,fill='currentColor') => h('text',{x,y,fill,fontSize:13},text);
    const title = loopT(left ? 'moment.left' : 'moment.right');
    return h('div', {key:title},
      h('strong',null,title),
      h('svg',{viewBox:'0 0 300 218',width:'100%',role:'img','aria-label':title},
        h('path',{d:'M100 190 V34 H252',stroke:'currentColor',opacity:.6,strokeWidth:6,fill:'none'}),
        line(100,110,x,110,color),
        h('polygon',{points:x+',110 '+(x+sign*13)+',103 '+(x+sign*13)+',117',fill:color}),
        line(252,34,252,112,'#d84238'),
        h('polygon',{points:'245,105 259,105 252,119',fill:'#d84238'}),
        label(94,208,'A'),label(83,99,'B'),label(left?33:145,99,'Fᵦ',color),
        label(145,22,'L = '+length+' m'),label(114,164,'h = '+height+' m'),
        label(204,137,'W = '+load+' N')),
      h('div',null,'ΣMₐ = '+(left?'':'−')+'Fᵦ h − W L'),
      h('p',null,loopT(left?'moment.balance':'moment.fail')+' '+fmt(left?moment/height:moment)+(left?' N':' N·m')));
  }
  return h('figure',{className:'loop-moment'},h('figcaption',null,loopT('moment.note')),
    h('div',{className:'loop-moment-pair'},panel(false),panel(true)));
}

function experimentControl(label, value, min, max, step, change) {
  return h('label',{className:'loop-experiment-control',key:label},
    h('span',null,label),h('input',{type:'range','aria-label':label,min,max,step,value,
      onChange:e=>change(Number(e.target.value))}),h('output',null,value));
}

function MomentLab({ initial }) {
  const [values,setValues]=useState(initial);
  return h('section',{className:'loop-experiment'},
    momentDiagram([values.join(' ')]),
    values.map((v,i)=>experimentControl(['h (m)','L (m)','W (N)'][i],v,
      Math.max(.01,Number((initial[i]*.25).toFixed(2))),Math.min(9999.99,Number((initial[i]*2).toFixed(2))),
      .01,n=>setValues(old=>old.map((x,j)=>j===i?n:x)))),
    h('button',{type:'button',className:'loop-btn loop-btn-secondary',onClick:()=>setValues(initial)},loopT('lab.reset')));
}

function curveInputs(lines) {
  const parts=lines.join(' ').trim().split(/\s+/);
  if (parts.length!==4 || !parts.every(x=>/^-?\d{1,2}(?:\.\d{1,2})?$/.test(x))) return null;
  const [a,b,c,x]=parts.map(Number);
  return Math.max(Math.abs(a),Math.abs(b),Math.abs(c))<=10 && Math.abs(x)<=3 ? [a,b,c,x] : null;
}

function curvePoint(a,b,c,x) {
  return {y:(a*x+b)*x+c, slope:2*a*x+b};
}

function CurveLab({initial}) {
  const [values,setValues]=useState(initial);
  const [step,setStep]=useState(0);
  const [a,b,c,x]=values;
  const {y,slope}=curvePoint(a,b,c,x);
  const fmt=n=>Number(n.toFixed(6));
  const X=t=>180+50*t;
  const limit=Math.max(2,Math.ceil(9*Math.abs(a)+3*Math.abs(b)+Math.abs(c)));
  const Y=v=>120-98*v/limit;
  const poly=Array.from({length:121},(_,i)=>{
    const t=i/20-3;
    return X(t)+','+Y(curvePoint(a,b,c,t).y);
  }).join(' ');
  const span=slope===0?3:Math.min(3,2*limit/Math.abs(slope));
  const lo=Math.max(-3,x-span), hi=Math.min(3,x+span);
  const equation='y = '+a+'x² '+(b<0?'− ':'+ ')+Math.abs(b)+'x '+(c<0?'− ':'+ ')+Math.abs(c);
  const answer='P('+x+', '+fmt(y)+')   ·   '+loopT('lab.slope')+' = '+fmt(slope);
  return h('figure',{className:'loop-experiment'},
    h('figcaption',null,equation),
    h('svg',{viewBox:'0 0 360 240',width:'100%',role:'img','aria-label':equation+' '+answer},
      h('path',{d:'M30 120H330 M180 22V218',stroke:'currentColor',opacity:.4}),
      [-3,-2,-1,1,2,3].map(t=>h('text',{key:t,x:X(t),y:136,textAnchor:'middle',fill:'currentColor',fontSize:11},t)),
      [limit,-limit].map(t=>h('text',{key:t,x:186,y:Y(t),fill:'currentColor',fontSize:11},t)),
      h('polyline',{points:poly,stroke:'#6863e8',strokeWidth:3,fill:'none'}),
      h('line',{x1:X(lo),y1:Y(y+slope*(lo-x)),x2:X(hi),y2:Y(y+slope*(hi-x)),stroke:'#d87528',strokeWidth:2,strokeDasharray:'6 4'}),
      h('circle',{cx:X(x),cy:Y(y),r:5,fill:'#d87528'})),
    h('strong',null,answer),
    h('p',null,loopT('lab.axes')),
    values.map((v,i)=>experimentControl(['a','b','c','x'][i],v,i===3?-3:-10,i===3?3:10,.01,
      n=>setValues(old=>old.map((u,j)=>j===i?n:u)))),
    h('p',{'aria-live':'polite'},[
      '1 / 3   '+loopT('lab.point')+'   f('+x+') = '+fmt(y),
      '2 / 3   '+loopT('lab.derive')+'   f′('+x+') = 2 × ('+a+') × ('+x+') + ('+b+') = '+fmt(slope),
      '3 / 3   '+loopT('lab.tangent')+'   y − ('+fmt(y)+') = '+fmt(slope)+' · (x − ('+x+'))'
    ][step]),
    h('div',{className:'loop-lab-buttons'},
      h('button',{type:'button',className:'loop-btn loop-btn-secondary',disabled:step===0,onClick:()=>setStep(step-1)},loopT('lab.previous')),
      h('button',{type:'button',className:'loop-btn loop-btn-primary',disabled:step===2,onClick:()=>setStep(step+1)},loopT('lab.next')),
      h('button',{type:'button',className:'loop-btn loop-btn-text',onClick:()=>{setValues(initial);setStep(0);}},loopT('lab.reset'))));
}

function lessonExperiment(lang,code) {
  const key=lang+':'+code.join(' ');
  if(lang==='study-steps') return lessonSteps(code);
  if(lang==='study-moment') {
    if(!momentDiagram(code)) return null;
    return h(MomentLab,{key,initial:code.join(' ').trim().split(/\s+/).map(Number)});
  }
  const initial=curveInputs(code);
  return initial ? h(CurveLab,{key,initial}) : null;
}

// The editor owns the delimiter contract. Standalone course readers without
// the editor vendor still support the same four forms.
function lessonMathAt(text, offset) {
  const vendor = typeof loopNoteEditorVendor === 'function' ? loopNoteEditorVendor()
    : typeof NoteEditorVendor !== 'undefined' && NoteEditorVendor ? NoteEditorVendor : null;
  if (vendor?.matchNoteFormula) return vendor.matchNoteFormula(text, offset);
  const open = text.startsWith('$$', offset) ? '$$' : text[offset] === '$' ? '$' : text.slice(offset, offset + 2);
  const end = { '$': '$', '$$': '$$', '\\(': '\\)', '\\[': '\\]' }[open];
  if (!end || (open === '$' && text[offset - 1] === '$')) return null;
  const display = open === '$$' || open === '\\[';
  const from = offset + open.length;
  for (let i = from; i < text.length && i - from <= 2048; i++) {
    if (!display && text[i] === '\n') break;
    if (text.startsWith(end, i)) {
      const tex = text.slice(from, i);
      if (!tex.trim() || open === '$' && (tex.trim() !== tex || /[\d$]/.test(text[i + 1] || '') || /^[+-]?[\d.,]+$/.test(tex))) return null;
      return { raw: text.slice(offset, i + end.length), tex, display };
    }
    if (text[i] === '$') break;
    if (text[i] === '\\' && /[\\$]/.test(text[i + 1] || '')) i++;
  }
  return null;
}

function renderInline(source, keyPrefix, allowRemoteImages = true, hardBreaks = false) {
  const text = String(source ?? '');
  // Tokenize before unescaping or joining lines: TeX is opaque to Markdown,
  // but emphasis around the formula must survive. Never scan code or URLs.
  const atoms = new Map();
  const expr = /\uE001\d+\uE002|(?<!`)(`+)(?!`)([^\n]*?)(?<!`)\1(?!`)|!\[[^\]\n]*\]\([^\s)]+\)|\]\(https?:\/\/[^\s)]+\)|\\[\\$`]|\\[[(]|\$\$?/g;
  let result = '', last = 0, m;
  while ((m = expr.exec(text))) {
    const key = keyPrefix + '-atom-' + m.index;
    let atom;
    if (m[0][0] === '\uE001') atom = m[0];
    else if (m[1]) atom = h('code', { key, className: 'loop-md-code-inline' }, m[2]);
    else {
      if (!/^(?:\$|\\[[(])/.test(m[0]) || m[0] === '\\[' && text[m.index - 1] === '!') continue;
      const formula = lessonMathAt(text, m.index);
      if (!formula || (m[0] === '\\[' && text.startsWith('(', m.index + formula.raw.length))) continue;
      atom = lessonFormula(formula, key);
      expr.lastIndex = m.index + formula.raw.length;
    }
    const marker = '\uE001' + atoms.size + '\uE002';
    atoms.set(marker, atom);
    result += text.slice(last, m.index) + marker;
    last = expr.lastIndex;
  }
  const joined = (result + text.slice(last)).replace(/ {2,}\n/g, '\uE000').replace(/\n/g, hardBreaks ? '\uE000' : ' ');
  return renderInlineProtected(protectInlineEscapes(joined), keyPrefix, allowRemoteImages, atoms);
}

// Replace only complete, identifiable math in this exact selection. Range textContent
// also includes hidden MathML and unrelated UI, so keep all prose from the host.
function lessonSelectionText(text, selection) {
  if (!text || selection?.rangeCount !== 1 || selection.isCollapsed || selection.toString().trim() !== text.trim()) return text;
  try {
    const range = selection.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const root = common.nodeType === 1 ? common : common.parentElement;
    const owned = '.loop-note-formula[data-raw],.loop-equation[data-raw],.loop-equation-inline[data-raw]';
    const selector = owned + ',.katex-display,.katex,math';
    const enclosing = root.closest(owned) || root.closest('.katex-display') || root.closest('.katex') || root.closest('math');
    const candidates = enclosing ? [enclosing] : root.querySelectorAll(selector);
    if (!candidates.length) return text;
    // Locate by DOM order, not a text search: a letter can appear in prose and
    // in multiple formulas. Only whitespace differs across rendered block edges.
    const gap = range.cloneRange();
    let result = '', last = 0, cursor = 0;
    const skipSpace = () => { while (cursor < text.length && /\s/.test(text[cursor])) cursor++; };
    const consume = value => {
      for (let i = 0; i < value.length; i++) {
        if (/\s/.test(value[i])) continue;
        skipSpace();
        if (text[cursor++] !== value[i]) return false;
      }
      return true;
    };
    for (const el of candidates) {
      if (!range.intersectsNode(el) || (!enclosing && el.parentElement?.closest(selector))) continue;
      const visible = el.innerText?.trim();
      if (!visible) continue;
      const bounds = range.cloneRange();
      bounds.selectNodeContents(el);
      if (range.compareBoundaryPoints(0, bounds) > 0 || range.compareBoundaryPoints(2, bounds) < 0) continue;
      gap.setEndBefore(el);
      if (!consume(gap.toString())) return text;
      gap.setStartAfter(el);
      skipSpace();
      let start = cursor;
      if (!consume(visible)) return text;
      let stop = cursor;
      if (el.closest('code,pre')) continue;
      let raw = el.dataset.raw;
      if (!raw) {
        const tex = el.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
        if (!tex?.trim()) continue;
        const display = el.matches('.katex-display,math[display="block"]') || el.querySelector('math[display="block"]');
        raw = display ? '\\[' + tex + '\\]' : '\\(' + tex + '\\)';
      }
      const formula = lessonMathAt(raw, 0);
      if (formula?.raw !== raw) continue;
      // Chromium may insert a newline at an inline MathML boundary even where
      // the adjacent DOM sibling is plain text on that same line.
      const edge = el.parentElement?.matches('span') && el.parentElement.childNodes.length === 1 ? el.parentElement : el;
      if (!formula.display && start > last && text[start - 1] === '\n' && edge.previousSibling?.nodeType === 3) start--;
      if (!formula.display && text[stop] === '\n' && edge.nextSibling?.nodeType === 3) stop++;
      result += text.slice(last, start) + raw;
      last = stop;
    }
    gap.setEnd(range.endContainer, range.endOffset);
    if (!consume(gap.toString()) || text.slice(cursor).trim()) return text;
    return result + text.slice(last);
  } catch { return text; }
}

function lessonSelectionSnapshot(selection) {
  const visible = selection.toString().trim();
  const raw = lessonSelectionText(visible, selection);
  const formula = raw !== visible || lessonMathAt(raw, 0)?.raw === raw;
  if (raw.length < 4 && !formula) return null;
  // Keep the existing prompt budget; it must not truncate a saved TeX block.
  const text = raw.slice(0, 1500);
  return { text, noteText: formula ? raw : text };
}

function lessonBlockAt(lines, i) {
  if (!/^\s*(?:\$\$|\\\[)/.test(lines[i])) return null;
  let raw = lines[i].trimStart();
  const end = raw.startsWith('$$') ? '$$' : '\\]';
  for (let j = i; j < lines.length && j - i < 64; j++) {
    if (j !== i) {
      if (/^\s*(```|~~~)/.test(lines[j])) break;
      raw += '\n' + lines[j];
    }
    if (raw.length > 2052) break;
    if (raw.length < 4 || !raw.trimEnd().endsWith(end)) continue;
    const formula = lessonMathAt(raw, 0);
    if (formula?.display && formula.raw === raw.trimEnd()) return { formula, next: j + 1 };
    break;
  }
  return null;
}

// Quotes and list continuations keep their own block boundaries. In particular
// a quoted code example must never start a formula (or an interactive lesson).
function lessonNestedLines(lines, prefix, inline, quote) {
  const result = [];
  let i = 0;
  while (i < lines.length) {
    const key = prefix + '-' + i;
    const fence = /^\s*(```+|~~~+)/.exec(lines[i]);
    if (fence) {
      const end = new RegExp('^\\s*' + fence[1] + '\\s*$');
      const start = ++i;
      while (i < lines.length && !end.test(lines[i])) i++;
      result.push(h('pre', { key }, h('code', null, lines.slice(start, i).join('\n'))));
      i++;
      continue;
    }
    const block = lessonBlockAt(lines, i);
    if (block) { result.push(lessonFormula(block.formula, key)); i = block.next; continue; }
    const start = i++;
    if (!quote || /\$\$|\\\[/.test(lines[start])) {
      while (i < lines.length && !/^\s*(?:```|~~~)/.test(lines[i]) && !lessonBlockAt(lines, i)) i++;
    }
    result.push(h(quote ? 'p' : 'span', { key }, inline(lines.slice(start, i).join('\n'), key, quote)));
  }
  return result;
}

/* 表格读端与 rich-markdown.js 的预览共用一套 GFM/Tiptap 拆列与对齐语义：
   同一 bundle 内 rich-markdown.js 的函数声明会被提升，可直接调用；只有单独加载本文件
   （例如只渲染 MarkdownView 的隔离 VM）时才走下面的等价回退，不依赖模块顺序。 */
function fallbackTableRow(line) {
  const text = String(line ?? '').trim();
  const cells = [];
  let cell = '';
  let slashes = 0;
  for (const ch of text) {
    if (ch === '|' && slashes % 2 === 0) {
      cells.push(cell);
      cell = '';
      slashes = 0;
      continue;
    }
    cell += ch;
    slashes = ch === '\\' ? slashes + 1 : 0;
  }
  cells.push(cell);
  if (cells.length > 1 && !cells[0].trim()) cells.shift();
  if (cells.length > 1 && !cells[cells.length - 1].trim()) cells.pop();
  return cells.map(value => value.trim().replace(/\\\|/g, '|'));
}

function readTableRow(line) {
  if (typeof splitTableRow === 'function') return splitTableRow(line);
  return fallbackTableRow(line);
}

function isTableSeparator(line) {
  if (typeof isTableSep === 'function') return isTableSep(line);
  if (!line || line.indexOf('-') < 0 || line.indexOf('|') < 0) return false;
  const cells = readTableRow(line);
  return cells.length > 0 && cells.every(cell => /^:?-{2,}:?$/.test(cell));
}

function readTableAlignments(line) {
  if (typeof tableAlignments === 'function') return tableAlignments(line);
  return readTableRow(line).map(cell => {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return null;
  });
}

function isBlockStart(lines, i) {
  const line = lines[i] || '';
  if (!line.trim() || /^\s*(?:\$\$|\\\[)/.test(line)) return true;
  if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
  if (/^\s{0,3}(```|~~~)/.test(line)) return true;
  if (/^\s{0,3}>\s?/.test(line)) return true;
  if (/^\s{0,3}([-*+]|\d+[.)])\s+/.test(line)) return true;
  if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) return true;
  if (line.trim() === LOOP_QUIZ_SENTINEL) return true;
  if (line.indexOf('|') >= 0 && isTableSeparator(lines[i + 1] || '')) return true;
  return false;
}

function MarkdownView({ source, readingBody = false, lessonPictures = false, onPictureAsk, autoPictures = false, onGoToday, allowRemoteImages = true, quizIdPrefix = 'loop-quiz' }) {
  const blocks = useMemo(() => {
    const inline = (text, keyPrefix, hardBreaks) => renderInline(text, keyPrefix, allowRemoteImages, hardBreaks);
    let text = String(source ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    text = text.replace(/^---\n[\s\S]*?\n---(?=\n|$)/, '');
    text = text.replace(/^:::\s*quiz[^\n]*\n[\s\S]*?^:::\s*$/gm, '\n\n' + LOOP_QUIZ_SENTINEL + '\n\n');
    text = text.replace(/^:::\s*[^\n]*$/gm, '');
    const lines = text.split('\n');
    const out = [];
    let i = 0;
    let key = 0;
    let quizSeen = 0;
    let pictureCount = 0;
    const push = (node, className) => { out.push(h('div', { key: 'md-' + (key++), className: 'loop-md-block ' + (className || '') }, node)); };
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      if (line.trim() === LOOP_QUIZ_SENTINEL) {
        push(h('div', { className: 'loop-md-quiz', id: quizIdPrefix + '-' + (quizSeen++) }, h(Icon, { name: 'target', size: 21 }), h('div', null,
          h('strong', null, loopT('course.markdown.quizTitle')),
          h('p', null, loopT('course.markdown.quizBody')),
          typeof onGoToday === 'function' ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: onGoToday }, loopT('course.goToday'), h(Icon, { name: 'arrow', size: 16 })) : null)), 'is-special');
        i++; continue;
      }
      const block = lessonBlockAt(lines, i);
      if (block) { push(lessonFormula(block.formula, 'eq'+i), 'is-special'); i=block.next; continue; }
      const fence = /^\s{0,3}(```+|~~~+)\s*([^\s`]*)/.exec(line);
      if (fence) {
        const marker = fence[1];
        const lang = fence[2] || '';
        const code = [];
        i++;
        const close = new RegExp('^\\s{0,3}' + marker + '+\\s*$');
        while (i < lines.length && !close.test(lines[i])) { code.push(lines[i]); i++; }
        if (lessonPictures && allowRemoteImages && i < lines.length) {
          if (lang === 'study-image' && code.length === 2 && code.every(line => line.trim()) &&
              code[0].length <= 100 && code[1].length <= 200) {
            const title = code[0].trim();
            const focus = code[1].trim();
            push(h(LessonImageSearch, { key: title, title, focus, onAsk: onPictureAsk, auto: autoPictures && pictureCount < 3 }), 'is-special');
            pictureCount++;
            i++;
            continue;
          }
          if (lang === 'study-crank' && code.length === 1 && /^\d{1,3}$/.test(code.join(' ').trim()) && Number(code[0]) <= 360) {
            push(h(SliderCrank, { key: code[0], initial: Number(code[0]) }), 'is-special');
            i++;
            continue;
          }
        }
        if ((lang === 'study-steps' || lang === 'study-moment' || lang === 'study-curve') && i < lines.length) {
          const diagram = lessonExperiment(lang,code);
          if (diagram) { i++; push(diagram, 'is-special'); continue; }
        }
        if (i < lines.length) i++;
        push(h('div', { className: 'loop-md-code-wrap' }, lang ? h('span', { className: 'loop-md-code-lang' }, lang) : null, h('pre', { tabIndex: 0 }, h('code', null, code.join('\n')))), 'is-special');
        continue;
      }
      const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (heading) {
        const level = Math.min(4, Math.max(2, heading[1].length + 1));
        push(h('h' + level, { className: 'loop-md-heading loop-md-h' + heading[1].length }, inline(heading[2], 'h' + key)), 'is-heading');
        i++; continue;
      }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { push(h('hr', { className: 'loop-md-hr' }), 'is-special'); i++; continue; }
      if (/^\s{0,3}>\s?/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) { quote.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i++; }
        push(h('blockquote', { className: 'loop-md-quote' }, lessonNestedLines(quote, 'q', inline, true)), 'is-special');
        continue;
      }
      if (line.indexOf('|') >= 0 && isTableSeparator(lines[i + 1] || '')) {
        const header = readTableRow(line);
        const alignments = readTableAlignments(lines[i + 1] || '');
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf('|') >= 0) { rows.push(readTableRow(lines[i])); i++; }
        const cellStyle = ci => alignments[ci] ? { textAlign: alignments[ci] } : undefined;
        push(h('div', { className: 'loop-md-tablewrap', tabIndex: 0, role: 'region', 'aria-label': loopT('course.markdown.tableAria') },
          h('table', { className: 'loop-md-table' },
            h('thead', null, h('tr', null, header.map((cell, ci) => h('th', { key: ci, scope: 'col', style: cellStyle(ci) }, inline(cell, 'th' + ci))))),
            h('tbody', null, rows.map((row, ri) => h('tr', { key: ri }, header.map((_, ci) => h('td', { key: ci, style: cellStyle(ci) }, inline(row[ci] || '', 'td' + ri + '-' + ci)))))))), 'is-special');
        continue;
      }
      const unordered = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
      const ordered = /^\s{0,3}\d+[.)]\s+(.*)$/.exec(line);
      if (unordered || ordered) {
        const isOrdered = Boolean(ordered);
        const items = [];
        while (i < lines.length) {
          const m = isOrdered ? /^\s{0,3}\d+[.)]\s+(.*)$/.exec(lines[i]) : /^\s{0,3}[-*+]\s+(.*)$/.exec(lines[i]);
          if (!m) break;
          let content = m[1];
          let task = null;
          if (!isOrdered) { task = /^\[([ xX])\]\s+(.*)$/.exec(content); if (task) content = task[2]; }
          i++;
          const parts = [content];
          const indent = m[0].length - m[1].length;
          while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s{2,}([-*+]|\d+[.)])\s+/.test(lines[i])) {
            parts.push(lines[i].slice(Math.min(indent, lines[i].search(/\S/)))); i++;
          }
          items.push(h('li', { key: 'li' + i, className: task ? 'loop-md-task-item' : undefined },
            task ? h('input', { type: 'checkbox', checked: task[1] !== ' ', disabled: true, readOnly: true, tabIndex: -1, 'aria-label': task[1] !== ' ' ? loopT('course.markdown.checked') : loopT('course.markdown.unchecked') }) : null,
            lessonNestedLines(parts, 'li' + i, inline, false)));
        }
        push(h(isOrdered ? 'ol' : 'ul', { className: 'loop-md-list' }, items), 'is-list');
        continue;
      }
      // 段落：保留原始行尾判断 Markdown 双空格硬换行；软换行仍用空格连接。
      const para = [line];
      i++;
      while (i < lines.length && !isBlockStart(lines, i)) { para.push(lines[i]); i++; }
      const paraText = para.map((row, index) => row.trim() + (index < para.length - 1 && / {2,}$/.test(row) ? '  ' : '')).join('\n');
      push(h('p', { className: 'loop-md-p' }, inline(paraText, 'p' + key)));
    }
    return out;
  }, [source, allowRemoteImages, quizIdPrefix, lessonPictures, autoPictures, onPictureAsk]);
  return h('div', { className: 'loop-md', 'data-reading-body': readingBody ? '' : undefined }, blocks);
}

function courseStatus(node) {
  return plainValue(node && (node.tier || node.raw_status || node.status)) || loopT('course.status.notStarted');
}

function nodeKey(node, index) {
  return String(node && (node.id || node.key || node.slug || node.number) || 'node-' + index);
}

// Compact display number only; never change the key used for reading or saving.
function lessonNumber(node, index) {
  const raw = plainValue(node.number).trim();
  const value = /^\d+$/.test(raw) ? raw.replace(/^0+(?=\d)/, '').padStart(2, '0') : raw;
  return value && value.length <= 6 ? value : String(index + 1).padStart(2, '0');
}

function lessonObjective(node) {
  const value = plainValue(node.objective).trim();
  return value === plainValue(node.title).trim() ? '' : value;
}

// Node ids are only unique inside a subject. Re-reading the library also
// replaces the subject object, including after a change of learning area.
function courseMasteryFor(snapshot, subject) {
  return subject && snapshot?.subject === subject ? snapshot.map : null;
}

// Each load belongs to a specific book, lesson and refresh. Retain the full
// server row: graph levels and lesson coverage answer different questions.
function requestCourseMastery(request, publish) {
  const { subject, area } = request;
  const subjectSlug = plainValue(subject.slug);
  let stale = false;
  const finish = body => {
    if (stale) return;
    const hits = Array.isArray(body?.subjects) ? body.subjects.filter(s => s?.slug === subjectSlug) : [];
    const report = hits.length === 1 ? hits[0] : null;
    const map = Object.create(null);
    for (const row of Array.isArray(report?.nodes) ? report.nodes : []) {
      if (typeof row?.nodeId === 'string' && row.nodeId) map[row.nodeId] = Object.hasOwn(map, row.nodeId) ? null : row;
    }
    publish({ request, subject, map });
  };
  loopCall('mastery', { subjectSlug, area }).then(finish, () => finish(null));
  return () => { stale = true; };
}

function subjectNodes(subject) {
  return Array.isArray(subject && subject.nodes) ? subject.nodes : [];
}

function nodeHasLesson(node) {
  return Boolean(nodeLessonSource(node));
}

function nodeLessonSource(node) {
  if (!node) return '';
  const lesson = node.lesson || {};
  return [node.lesson_md, lesson, lesson.markdown, lesson.content, lesson.lesson_md, node.content]
    .find(value => typeof value === 'string' && value.trim()) || '';
}

// Signals for a reader suggestion, never a grade or a progress event.
function lessonGaps(source, total) {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g,'\n')
    .replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '')
    .replace(/^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~)\s*$/gm,'')
    .replace(/^::: *quiz\b[^\n]*\n[\s\S]*?^:::\s*$/gm,'')
    .replace(/^ *(?:#{1,6} |:::).*$/gm,'');
  const gaps = [];
  if (text.replace(/\s/g,'').length < 120) gaps.push('explain');
  if (!/例如|比如|举例|假设|示例|例题|案例|设有|比如说|\b(example|suppose|consider|imagine|for instance)\b/i.test(text)) gaps.push('example');
  if (!(total > 0) && !/练习|试一试|请你|自测|\b(exercise|try it|practice|quiz)\b/i.test(text)) gaps.push('exercise');
  return gaps;
}

function LessonDepth({ value, change }) {
  return h('label', { className: 'loop-depth' }, loopT('lesson.depth'),
    h('select', { value, onChange: e => change(e.target.value) },
      ['quick','standard','deep'].map(id => h('option', { key:id, value:id }, loopT('lesson.' + id)))));
}

function LessonReview({ gaps, busy, onDraft, depth, change }) {
  return h('details', { className: 'loop-review-material' },
    h('summary', null, loopT('lesson.review') + (gaps.length ? ' · ' + gaps.map(id => loopT('lesson.' + id)).join(' / ') : '')),
    h('p', null, loopT('lesson.caution')),
    h(LessonDepth, {value:depth, change}),
    h('button', {type:'button', className:'loop-btn loop-btn-secondary', disabled:busy, onClick:onDraft},
      loopT(busy ? 'course.tutor.busy' : 'lesson.draft')));
}

function LessonOutline({ node, busy, onStart, depth, change, onRefresh, loading }) {
  const seen = new Set([plainValue(node.title).trim(), lessonObjective(node), '', '{}', '[]']);
  const points = ['problem', 'concepts', 'pitfalls', 'practice']
    .map(key => [key, plainValue(node[key]).trim()])
    .filter(([, value]) => { if (seen.has(value)) return false; seen.add(value); return true; });
  return h('section', { className: 'loop-lesson-outline' },
    h('h2', null, loopT('course.build.title')),
    h('p', null, loopT('course.build.hint')),
    h(LessonDepth, { value:depth, change }),
    h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: busy || loading, onClick: () => onStart(node) },
      loopT(busy ? 'course.tutor.busy' : 'course.build.start')),
    onRefresh ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', disabled: busy || loading, onClick: onRefresh },
      h(Icon, { name: 'refresh', size: 16 }), loopT(loading ? 'course.page.refreshing' : 'course.page.refresh')) : null,
    points.map(([key, value]) => h('div', { key }, h('h3', null, loopT('course.lesson.' + key)), h('p', null, value))));
}

// Declarative steps only. Keep malformed blocks readable as ordinary code.
function lessonSteps(lines) {
  if (lines.length < 2 || lines.length > 10) return null;
  const steps = lines.map(line => readTableRow(line).map(part => part.trim()));
  if (!steps.every(row => row.length === 2 && row[0] && row[1] && row[0].length <= 80 && row[1].length <= 600)) return null;
  return h('ol', { className: 'loop-lesson-steps' }, steps.map(([label, detail], index) =>
    h('li', { key: index }, h('details', null, h('summary', null, label), h('p', null, detail)))));
}

function statusTone(status) {
  if (/已学完|已掌握|完成/.test(status)) return 'jade';
  if (/学习中|进行/.test(status)) return 'amber';
  return 'quiet';
}

/* 状态词是数据值：颜色、进度与排序继续按原始标记判断，只有显示时翻成当前语言。
   宿主给的自定义状态原样显示，不硬套成三档。 */
const STATUS_TIER_KEYS = [
  { re: /已学完|已掌握|完成/, key: 'tier.learned' },
  { re: /学习中|进行/, key: 'tier.learning' },
  { re: /未开始/, key: 'tier.new' },
];

function courseStatusLabel(status) {
  const raw = plainValue(status).trim();
  if (!raw) return loopT('tier.new');
  const hit = STATUS_TIER_KEYS.find(item => item.re.test(raw));
  return hit ? loopT(hit.key) : raw;
}

// 随堂题标记里的层级词（`::: quiz 一级 锚点: …`）属于数据；显示时按字典翻译。
const QUIZ_LEVEL_KEYS = { '一级': 'course.quiz.level1', '二级': 'course.quiz.level2' };

function quizLevelLabel(level) {
  const raw = plainValue(level).trim();
  if (!raw) return '';
  return QUIZ_LEVEL_KEYS[raw] ? loopT(QUIZ_LEVEL_KEYS[raw]) : raw;
}

// 右侧题目栏的清单：只读正文里的 ::: quiz 锚点，题目本身仍在回访题库里，不在这里作答。
function lessonQuizzes(node) {
  const source = nodeLessonSource(node);
  const out = [];
  const re = /^:::\s*quiz\b([^\n]*)$/gm;
  let match;
  while ((match = re.exec(source))) {
    const meta = match[1] || '';
    const anchor = /锚点\s*[:：]\s*(.+)$/.exec(meta);
    out.push({
      level: /一级/.test(meta) ? '一级' : /二级/.test(meta) ? '二级' : '',
      label: anchor ? anchor[1].trim() : '',
    });
  }
  return out;
}

/* 记忆卡张数：题库里标了 `卡片:true` 的客观题。卡片不是单独一份数据——
   它就是同一道题，所以这里只数，不发请求、不改任何东西。 */
function lessonCardCount(node) {
  const pool = node && node.pool;
  if (!pool || typeof pool !== 'object') return 0;
  let count = 0;
  for (const list of Object.values(pool)) {
    if (Array.isArray(list)) count += list.filter(q => q && q.卡片 === true).length;
  }
  return count;
}

function CourseNodeList({ subject, onOpen, gap }) {
  const nodes = subjectNodes(subject);
  // 只有清单真的在的时候才逐节点标「无来源」；清单没产出是另一件事，报在科目页顶
  const missing = gap && gap.present ? new Set(gap.missing.map(String)) : null;
  if (!nodes.length) return h('div', { className: 'loop-empty-inline' }, h('p', { className: 'loop-empty-inline-title' }, loopT('course.list.empty')), h('p', null, loopT('course.list.emptyBody')));
  return h('div', { className: 'loop-node-list' }, nodes.map((node, i) => {
    const status = courseStatus(node);
    const objective = lessonObjective(node);
    const nodeId = String(plainValue(node.id));
    return h('button', { key: nodeKey(node, i), type: 'button', className: 'loop-node-item', onClick: () => onOpen(nodeKey(node, i)) },
      h('span', { className: 'loop-node-number', title: plainValue(node.number) }, lessonNumber(node, i)),
      h('span', { className: 'loop-node-copy' },
        h('span', { className: 'loop-node-tags' }, h(Pill, { tone: statusTone(status) }, courseStatusLabel(status)), node.kind ? h('span', { className: 'loop-node-kind' }, plainValue(node.kind)) : null,
          !nodeHasLesson(node) ? h('span', { className: 'loop-node-kind' }, loopT('desk.outline')) : null,
          missing && missing.has(nodeId) ? h('span', { className: 'loop-node-source', title: loopT('course.list.sourceMissingTitle', { node: nodeId }) }, loopT('course.source.missing')) : null),
        h('strong', { className: 'loop-node-title' }, plainValue(node.title) || loopT('pano.node.untitled')),
        objective ? h('span', { className: 'loop-node-objective' }, objective) : null),
      h('span', { className: 'loop-node-arrow' }, h(Icon, { name: 'arrow', size: 19 })));
  }));
}

/* 课程规划：把 AI 生成的大纲摊开给用户确认。只读 payload 里已有的大纲字段
   （目标 / 前置 / 章节 / 来源缺口），不在这里改文件；「调整」与「开始第一节」
   都开 course-design 会话，由它改文件并重新校验，页面刷新后按文件重读。 */
function CoursePlanPanel({ subject, nodes, gap, onOpen, onAdjust, onStart, busy }) {
  const [ask, setAsk] = useState('');
  const [asking, setAsking] = useState(false);
  const stages = nodes.filter(n => plainValue(n.kind) === '实验').length;
  const unread = nodes.filter(n => !nodeHasLesson(n)).length;
  const levels = nodes.length ? Math.max(...nodes.map(n => Number(n.level) || 0)) + 1 : 0;
  const first = nodes[0] || null;
  const firstPrereq = first && Array.isArray(first.prerequisites) ? first.prerequisites.map(String).filter(Boolean) : [];
  const startNode = nodes.find(n => !nodeHasLesson(n)) || first;
  const missing = gap && gap.present ? new Set(gap.missing.map(String)) : null;
  const send = event => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    const value = ask.trim();
    if (!value || busy) return;
    onAdjust(value);
    setAsk('');
    setAsking(false);
  };
  return h('section', { className: 'loop-plan', 'aria-labelledby': 'loop-plan-title' },
    h('header', { className: 'loop-plan-head' },
      h('div', null,
        h('p', { className: 'loop-kicker' }, loopT('course.plan.kicker')),
        h('h2', { id: 'loop-plan-title' }, loopT('course.plan.title'))),
      h('div', { className: 'loop-plan-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', disabled: Boolean(busy), onClick: () => setAsking(v => !v) }, h(Icon, { name: 'edit', size: 16 }), loopT('course.plan.adjust')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: Boolean(busy) || !startNode, onClick: () => onStart(startNode) }, loopT('course.plan.start'), h(Icon, { name: 'arrow', size: 16 })))),
    h('dl', { className: 'loop-plan-facts' },
      h('div', null, h('dt', null, loopT('course.plan.scope')), h('dd', null, loopT('course.plan.scopeValue', { nodes: nodes.length, levels, stages }))),
      h('div', null, h('dt', null, loopT('course.plan.prereq')), h('dd', null, firstPrereq.length ? firstPrereq.join(loopT('common.listSep')) : loopT('course.plan.prereqNone'))),
      h('div', null, h('dt', null, loopT('course.plan.gaps')), h('dd', null,
        missing && missing.size ? loopT('course.plan.gapsValue', { count: missing.size }) : (gap && gap.present ? loopT('course.plan.gapsNone') : loopT('course.plan.gapsUnknown')))),
      unread ? h('div', null, h('dt', null, loopT('course.plan.unreadLabel')), h('dd', null, loopT('course.plan.unread', { count: unread }))) : null),
    asking ? h('form', { className: 'loop-plan-ask', onSubmit: send },
      h('textarea', {
        rows: 2, maxLength: 400, value: ask, autoFocus: true, placeholder: loopT('course.plan.askPh'),
        'aria-label': loopT('course.plan.askPh'), onChange: event => setAsk(event.target.value),
      }),
      h('button', { type: 'submit', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: Boolean(busy) || !ask.trim() },
        busy ? loopT('course.plan.askBusy') : loopT('course.plan.askSend'))) : null,
    h('div', { className: 'loop-node-list loop-plan-list' }, nodes.map((node, i) => {
      const status = courseStatus(node);
      const nodeId = String(plainValue(node.id));
      const objective = lessonObjective(node);
      const sources = Array.isArray(node.resources) ? node.resources.length : 0;
      return h('button', { key: nodeKey(node, i), type: 'button', className: 'loop-node-item', onClick: () => onOpen(nodeKey(node, i)) },
        h('span', { className: 'loop-node-number', title: plainValue(node.number) }, lessonNumber(node, i)),
        h('span', { className: 'loop-node-copy' },
          h('span', { className: 'loop-node-tags' },
            h(Pill, { tone: statusTone(status) }, courseStatusLabel(status)),
            node.kind ? h('span', { className: 'loop-node-kind' } , plainValue(node.kind)) : null,
            sources ? h('span', { className: 'loop-node-kind' }, loopT('course.plan.sources', { count: sources })) : null,
            missing && missing.has(nodeId) ? h('span', { className: 'loop-node-source', title: loopT('course.list.sourceMissingTitle', { node: nodeId }) }, loopT('course.source.missing')) : null,
            !nodeHasLesson(node) ? h('span', { className: 'loop-node-kind' }, loopT('course.page.noLesson')) : null),
          h('strong', { className: 'loop-node-title' }, plainValue(node.title) || loopT('pano.node.untitled')),
          objective ? h('span', { className: 'loop-node-objective' }, objective) : null),
        h('span', { className: 'loop-node-arrow' }, h(Icon, { name: 'arrow', size: 19 })));
    })),
    h('p', { className: 'loop-plan-foot' }, loopT('course.plan.foot')));
}

// Never infer readiness from old question totals, a self-rating or a graph
// level alone. A stale/contradictory report is not a failed assessment either.
function lessonCheckpoint(node, evidence) {
  const cp = evidence?.checkpoint;
  if (!cp || !node?.id || String(node.id) !== evidence.nodeId) return null;
  const { covered, total, available, reason, action, ready } = cp;
  if (![covered, total, available, evidence.level].every(n => Number.isSafeInteger(n) && n >= 0) ||
      covered > total || evidence.level > 5 || typeof ready !== 'boolean') return null;
  if (!['no-pool', 'unattempted', 'miss', 'hinted', 'partial', 'consolidate', 'ready'].includes(reason)) return null;
  if (ready !== (reason === 'ready') || (total === 0) !== (reason === 'no-pool')) return null;
  if (ready !== (total > 0 && covered === total && evidence.level >= 3) || (!total && available)) return null;
  if (![evidence.answered, evidence.correct, evidence.independent].every(n => Number.isSafeInteger(n) && n >= 0)
      || evidence.independent > evidence.correct || evidence.correct > evidence.answered || covered > evidence.independent) return null;
  if (action !== (ready ? 'next' : available ? 'check' : 'recall')) return null;
  return cp;
}

function LessonAcceptance({ node, evidence, loading, nextNode, onOpenNext, onCheck, onRecall, onRetry }) {
  if (!nodeHasLesson(node)) return null;
  const cp = loading ? null : lessonCheckpoint(node, evidence);
  const reason = loading ? 'loading' : cp?.reason || 'unavailable';
  const next = cp?.action === 'next' && nextNode && onOpenNext;
  const check = cp?.action === 'check' && onCheck;
  const metric = (key, value) => h('div', null, h('dt', null, loopT('course.accept.' + key)), h('dd', null, value));
  return h('section', { className: 'loop-accept' + (cp?.ready ? ' is-pass' : ''), id: 'loop-accept',
    'data-checkpoint': reason, tabIndex: -1, 'aria-labelledby': 'loop-accept-title', 'aria-busy': !!loading },
    h('header', { className: 'loop-accept-head' },
      h('h2', { id: 'loop-accept-title' }, loopT('course.accept.title')),
      cp ? h('span', { className: 'loop-accept-verdict' }, loopT('course.accept.status.' + reason)) : null),
    cp ? h('dl', { className: 'loop-accept-facts' },
      cp.total ? metric('coverage', `${cp.covered} / ${cp.total}`) : null,
      metric('level', 'L' + evidence.level),
      metric('available', String(cp.available)),
      evidence.recall ? metric('recallSelf', recallGradeText(evidence.recall)) : null) : null,
    h('p', { className: 'loop-accept-note', role: 'status' }, loopT('course.accept.reason.' + reason)),
    h('div', { className: 'loop-accept-next' },
      check && typeof evidence.focus === 'string' && evidence.focus.trim()
        ? h('span', { className: 'loop-accept-focus' }, loopT('course.accept.focus', { point: evidence.focus.trim() })) : null,
      next ? h('span', null, loopT('course.accept.next', { node: plainValue(nextNode.title) || loopT('pano.node.untitled') })) : null,
      !cp && !loading && onRetry ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-accept-retry', onClick: onRetry }, loopT('today.retryShort')) : null,
      next || check ? h('button', { type: 'button', className: 'loop-btn loop-btn-primary', 'data-next': cp.action,
        onClick: next || check }, loopT(next ? 'course.accept.nextGo' : 'review.lesson.title'), h(Icon, { name: 'arrow', size: 16 })) :
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', 'data-next': 'recall', onClick: onRecall },
          loopT(evidence?.recall && cp ? 'course.accept.viewRecall' : 'course.accept.recallGo'))));
}

/* 学习结算：结束学习时把「这一段时间到底发生了什么」摊出来。
   数据全部来自事件聚合（/loop/session-summary）；没有事件就说没有证据，不凑数字。 */
function LessonSummaryDialog({ open, area, onClose, onOpenNode }) {
  const [state, setState] = useState({ loading: false, data: null, error: '' });
  useEffect(() => {
    if (!open) return undefined;
    const from = new Date(); from.setHours(0, 0, 0, 0);
    let stale = false;
    setState({ loading: true, data: null, error: '' });
    loopCall('session-summary', { area, from: from.toISOString(), to: new Date().toISOString() })
      .then(body => { if (!stale) setState({ loading: false, data: body, error: '' }); })
      .catch(error => { if (!stale) setState({ loading: false, data: null, error: errorText(error) }); });
    return () => { stale = true; };
  }, [open, area]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  const data = state.data;
  const empty = data && data.events === 0;
  return h('div', { className: 'loop-dialog-backdrop', role: 'presentation', onClick: event => { if (event.target === event.currentTarget) onClose(); } },
    h('div', { className: 'loop-dialog loop-summary', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-summary-title' },
      h('header', { className: 'loop-dialog-head' },
        h('div', null, h('p', { className: 'loop-kicker' }, loopT('course.summary.kicker')), h('h2', { id: 'loop-summary-title' }, loopT('course.summary.title'))),
        h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', 'aria-label': loopT('course.summary.close'), onClick: onClose }, h(Icon, { name: 'close', size: 18 }))),
      state.loading ? h('p', { className: 'loop-dialog-note' }, h(Spinner, { label: loopT('course.summary.loading') })) : null,
      state.error ? h('p', { className: 'loop-dialog-error', role: 'alert' }, state.error) : null,
      data ? (empty
        ? h('p', { className: 'loop-dialog-note' }, loopT('course.summary.empty'))
        : h('div', { className: 'loop-summary-body' },
          h('div', { className: 'loop-summary-facts' },
            h('span', null, h('em', null, loopT('course.summary.minutes')), h('strong', null, loopT('course.summary.minutesValue', { n: data.minutes }))),
            h('span', null, h('em', null, loopT('course.summary.newNodes')), h('strong', null, String(data.newNodes))),
            h('span', null, h('em', null, loopT('course.summary.mastered')), h('strong', null, String(data.mastered.length))),
            h('span', null, h('em', null, loopT('course.summary.weak')), h('strong', null, String(data.weak.length)))),
          h('div', { className: 'loop-summary-lists' },
            h('section', null,
              h('h3', null, loopT('course.summary.mastered')),
              data.mastered.length
                ? h('ul', null, data.mastered.map(item => h('li', { key: item.subjectSlug + item.nodeId }, h(Icon, { name: 'check', size: 15 }), item.title)))
                : h('p', { className: 'loop-dialog-note' }, loopT('course.summary.masteredNone'))),
            h('section', null,
              h('h3', null, loopT('course.summary.weak')),
              data.weak.length
                ? h('ul', null, data.weak.map(item => h('li', { key: JSON.stringify([item.subjectSlug, item.nodeId]) }, h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => onOpenNode(item) }, item.title))))
                : h('p', { className: 'loop-dialog-note' }, loopT('course.summary.weakNone')))),
          data.next ? h('p', { className: 'loop-summary-next' }, loopT('course.summary.next', { node: data.next.title })) : null)) : null,
      h('footer', { className: 'loop-dialog-actions' },
        data && data.weak.length ? h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-sm', onClick: () => onOpenNode(data.weak[0]) }, loopT('course.summary.reinforce')) : null,
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-sm', onClick: onClose }, loopT('course.summary.done')))));
}

/* 课程单元状态条：一屏里先回答「这一节有什么、答到哪、有没有来源」，回访面板在页脚。
   算术在 unit-summary.js（纯函数）；这里只排版，不另算。 */
function UnitStrip({ summary, evidence, onRecall }) {
  const counts = evidence?.originals || summary;
  const independent = evidence ? evidence.independent : summary.independentRight;
  const answered = evidence ? evidence.answered : summary.answered;
  const right = evidence ? evidence.correct : summary.right;
  const source = summary.hasSource === null ? loopT('course.source.listMissing') : (summary.hasSource ? loopT('course.source.present') : loopT('course.source.missing'));
  return h('div', { className: 'loop-unit-strip', role: 'group', 'aria-label': loopT('course.unit.aria') },
    h('span', { className: 'loop-unit-cell' },
      h('span', { className: 'loop-unit-label' }, loopT('course.unit.text')), h('strong', null, loopT('course.unit.chars', { count: summary.chars }))),
    h('span', { className: 'loop-unit-cell' },
      h('span', { className: 'loop-unit-label' }, loopT('course.unit.quiz')), h('strong', null, counts.total ? `${counts.answered} / ${counts.total}` : loopT('course.unit.none'))),
    h('span', { className: 'loop-unit-cell' },
      h('span', { className: 'loop-unit-label' }, loopT('course.unit.evidence')),
      h('strong', { title: answered && independent != null ? loopT('course.unit.evidenceTitle', { right, independent }) : '' },
        !answered ? '—' : independent == null ? loopT('course.unit.rightOnly', { right }) : loopT('course.unit.evidenceValue', { independent, answered }))),
    h('span', { className: 'loop-unit-cell' + (summary.hasSource === false ? ' is-missing' : '') },
      h('span', { className: 'loop-unit-label' }, loopT('course.unit.source')),
      h('strong', { title: summary.hasSource === false ? loopT('course.unit.sourceTitle') : '' }, source)),
    summary.cards > 0 ? h('span', { className: 'loop-unit-cell' },
      h('span', { className: 'loop-unit-label' }, loopT('course.unit.cards')),
      h('strong', { title: loopT('course.unit.cardsTitle') }, String(summary.cards))) : null,
    h('button', { type: 'button', className: 'loop-unit-recall', onClick: onRecall }, loopT('course.unit.recall')));
}

function GraphDetails({ node, id, risk, verdict, subjectSlug }) {
  const [snapshot, setSnapshot] = useState(null);
  const area = loopGetActiveArea();
  const request = useMemo(() => subjectSlug && !verdict ? { subject: { slug: subjectSlug }, area } : null,
    [subjectSlug, area, verdict]);
  useEffect(() => {
    if (request) return requestCourseMastery(request, setSnapshot);
  }, [request]);
  const loading = request && snapshot?.request !== request;
  const report = verdict || courseMasteryFor(snapshot, request?.subject)?.[id];
  const skills = (risk?.skills || []).filter(s => subjectSlug && s.subjectSlug === subjectSlug);
  const weak = skills.filter(s => s.level === 'high' || s.level === 'consolidate');
  const scheduled = skills.filter(s => parseDate(s.dueAt)).sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  const now = Date.now();
  const due = scheduled.filter(s => Date.parse(s.dueAt) <= now);
  const names = list => [...new Set(list.map(s => s.anchor || s.title || s.question).filter(Boolean))].join(loopT('common.listSep'));
  const status = courseStatusLabel(courseStatus(node));
  const progress = report ? loopT('course.graph.attempts', { status, answered: report.answered, independent: report.independent }) : status;
  const mastery = report ? `L${report.level} · ${loopT('course.level.' + report.reason)}`
    : loopT(loading ? 'common.loading' : 'course.graph.unavailable');
  const review = due.length ? names(due) : scheduled.length
    ? loopT('course.graph.nextReview', { time: dateTimeText(scheduled[0].dueAt), name: names([scheduled[0]]) })
    : loopT('course.graph.unscheduled');
  return h(React.Fragment, null,
    h('p', null, loopT('course.graph.progress', { progress })),
    h('p', null, loopT('course.graph.mastery', { mastery })),
    h('p', null, loopT('course.graph.weak', { names: names(weak) || loopT('course.graph.noWeak') })),
    h('p', null, loopT('course.graph.review', { review })));
}

const GRAPH_LEGEND = [
  { tone: 'risk-high', labelKey: 'level.high' },
  { tone: 'risk-consolidate', labelKey: 'level.consolidate' },
  { tone: 'risk-stable', labelKey: 'level.stable' },
  { tone: 'risk-untested', labelKey: 'course.graph.legendUntested' },
  { tone: 'risk-learning', labelKey: 'tier.learning' },
  { tone: 'risk-new', labelKey: 'tier.new' },
];

/**
 * 知识图谱视图：前置依赖分层布点，已学节点按回访风险染色。
 * 布局与风险聚合的纯计算在 graph-layout.js（loopGraphLayout / loopNodeRisk / loopNodeTone）。
 */
function KnowledgeGraph({ nodes, weakSkills, mastery, subjectSlug, onOpen }) {
  const [full, setFull] = useState(false);
  const [selected, select] = useState(null);
  const [hover, highlight] = useState(null);
  const [size, resize] = useState({ width: 960, height: 340 });
  const frame = useRef(null), stage = useRef(null), canvas = useRef(null), percent = useRef(null);
  const camera = useRef({ x: 0, y: 0, z: 1 }), drag = useRef(null);
  const graph = useMemo(() => loopGraphLayout(nodes, size), [nodes, size]);
  const fit = Math.min(size.width / graph.width, size.height / graph.height, 1.25);
  const move = (x, y, z) => {
    camera.current = { x, y, z };
    canvas.current.style.transform = `translate(${x}px,${y}px) scale(${z})`;
    percent.current.textContent = `${Math.round(z * 100)}%`;
  };
  const center = z => move(Math.max(0, (size.width - graph.width * z) / 2), Math.max(0, (size.height - graph.height * z) / 2), z);
  const zoom = (factor, px = size.width / 2, py = size.height / 2) => {
    const { x, y, z } = camera.current;
    const next = Math.max(Math.min(fit, .2), Math.min(3, z * factor));
    move(px - (px - x) * next / z, py - (py - y) * next / z, next);
  };
  const visible = !!graph.keys.length;
  React.useLayoutEffect(() => {
    if (!visible) return;
    const box = stage.current;
    if (full) frame.current.showModal();
    const measure = () => {
      const width = box.clientWidth, height = box.clientHeight;
      if (width && height) resize(old => old.width === width && old.height === height ? old : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => { observer.disconnect(); drag.current = null; };
  }, [full, visible]);
  React.useLayoutEffect(() => {
    const box = stage.current;
    if (!box) return;
    center(full ? fit : Math.min(1, Math.max(.8, fit)));
    const wheel = e => {
      e.preventDefault();
      const rect = box.getBoundingClientRect();
      zoom(Math.exp(-Math.max(-160, Math.min(160, e.deltaY * (e.deltaMode ? 24 : 1))) * .002), e.clientX - rect.left, e.clientY - rect.top);
    };
    box.addEventListener('wheel', wheel, { passive: false });
    return () => box.removeEventListener('wheel', wheel);
  }, [full, size, graph.width, graph.height]);
  const toggle = () => {
    highlight(null);
    if (full) frame.current.close();
    setFull(!full);
    if (full) requestAnimationFrame(() => frame.current?.querySelector('[data-map=expand]')?.focus({ preventScroll: true }));
  };
  const control = (action, onClick, content) => {
    const label = loopT('map.' + action);
    return h('button', { type: 'button', 'data-map': action, title: label, 'aria-label': label, onClick }, content || label);
  };
  const active = hover || selected;
  const before = new Set(), after = new Set();
  if (active) for (const edge of graph.edges) {
    if (edge.to === active) before.add(edge.from);
    if (edge.from === active) after.add(edge.to);
  }
  const names = incoming => graph.edges.filter(e => (incoming ? e.to : e.from) === selected)
    .map(e => graph.byId.get(incoming ? e.from : e.to).title).join(loopT('common.listSep'));
  const detail = graph.byId.get(selected);
  const risk = useMemo(() => loopNodeRisk(nodes, weakSkills || []), [nodes, weakSkills]);
  if (!graph.keys.length) return h('div', { className: 'loop-empty-inline' }, h('p', { className: 'loop-empty-inline-title' }, loopT('course.graph.empty')), h('p', null, loopT('pano.map.emptyNodesBody')));
  return h(full ? 'dialog' : 'div', { className: 'loop-graph', ref: frame, 'aria-label': loopT('course.page.tabGraph'),
    onCancel: e => { e.preventDefault(); toggle(); } },
    h('div', { className: 'loop-map-head' },
    h('div', { className: 'loop-graph-legend', role: 'list', 'aria-label': loopT('course.graph.legendAria') }, GRAPH_LEGEND.map(item =>
      h('span', { key: item.tone, className: 'loop-graph-legend-item', role: 'listitem' },
        h('i', { className: 'loop-graph-dot loop-' + item.tone, 'aria-hidden': 'true' }), loopT(item.labelKey)))),
    h('div', { className: 'loop-map-tools' },
      control('out', () => zoom(.8), '−'), control('reset', () => center(1), h('span', { ref: percent })),
      control('in', () => zoom(1.25), '+'), control('fit', () => center(fit)), control(full ? 'exit' : 'expand', toggle))),
    h('div', { className: 'loop-graph-scroll', ref: stage, tabIndex: 0, role: 'region', 'aria-label': loopT('course.graph.scrollAria'),
      onPointerDown: e => {
        if (e.button || !e.isPrimary || e.target.closest('button')) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, dx: e.clientX - camera.current.x, dy: e.clientY - camera.current.y };
      },
      onPointerMove: e => {
        const start = drag.current;
        if (start?.id === e.pointerId) move(e.clientX - start.dx, e.clientY - start.dy, camera.current.z);
      },
      onLostPointerCapture: () => { drag.current = null; },
      onKeyDown: e => {
        const delta = { ArrowLeft: [48,0], ArrowRight: [-48,0], ArrowUp: [0,48], ArrowDown: [0,-48] }[e.key];
        if (!delta) return;
        e.preventDefault();
        const { x,y,z } = camera.current;
        move(x + delta[0], y + delta[1], z);
      } },
      h('div', { className: 'loop-graph-canvas', ref: canvas, style: { width: graph.width + 'px', height: graph.height + 'px' } },
        h('svg', { className: 'loop-graph-edges', width: graph.width, height: graph.height, viewBox: `0 0 ${graph.width} ${graph.height}`, 'aria-hidden': 'true', focusable: 'false' },
          graph.edges.map((edge, i) => h('path', { key: edge.from + '>' + edge.to + i, d: edge.d, className: 'loop-graph-edge' + (edge.from === active || edge.to === active ? ' is-linked' : '') }))),
        graph.keys.map((key, index) => {
          const nodeData = graph.byId.get(key);
          const pos = graph.positions.get(key);
          const riskInfo = risk.get(key);
          const status = courseStatus(nodeData);
          const tone = loopNodeTone(status, riskInfo);
          const prereqTitles = (Array.isArray(nodeData.prerequisites) ? nodeData.prerequisites : [])
            .map(id => { const p = graph.byId.get(id); return p ? plainValue(p.title) : null; }).filter(Boolean);
          const verdict = mastery && mastery[key] ? mastery[key] : null;
          return h('button', {
            key, type: 'button',
            className: 'loop-graph-node loop-' + tone + (active === key ? ' is-current' : before.has(key) ? ' is-before' : after.has(key) ? ' is-after' : active ? ' is-dim' : ''),
            'aria-pressed': selected === key,
            onMouseEnter: () => highlight(key), onMouseLeave: () => highlight(null),
            onFocus: e => {
              if (!e.target.matches(':focus-visible')) return;
              highlight(key);
              const { x,y,z } = camera.current;
              if (x + pos.x*z < 0 || x + (pos.x+pos.w)*z > size.width || y + pos.y*z < 0 || y + (pos.y+pos.h)*z > size.height)
                move(size.width/2 - (pos.x+pos.w/2)*z, size.height/2 - (pos.y+pos.h/2)*z, z);
            }, onBlur: () => highlight(null),
            style: { left: pos.x + 'px', top: pos.y + 'px', width: pos.w + 'px', height: pos.h + 'px' },
            title: prereqTitles.length ? loopT('course.graph.prereq', { names: prereqTitles.join(loopT('common.listSep')) }) : loopT('course.graph.noPrereq'),
            onClick: () => select(selected === key ? null : key),
          },
            h('span', { className: 'loop-graph-node-number', title: plainValue(nodeData.number) }, lessonNumber(nodeData, index)),
            h('span', { className: 'loop-graph-node-copy' },
              h('strong', { className: 'loop-graph-node-title' }, plainValue(nodeData.title) || loopT('pano.node.untitled')),
              h('span', { className: 'loop-graph-node-meta' },
                riskInfo ? loopLevelText(riskInfo.level) + (riskInfo.skills.length > 1 ? loopT('level.skills', { count: riskInfo.skills.length }) : '') : courseStatusLabel(status),
                verdict ? h('em', { className: 'loop-graph-node-level', title: loopT('course.level.hint', { reason: loopT('course.level.' + verdict.reason) }) }, 'L' + verdict.level) : null)));
        }))),
    detail ? h('section', { className: 'loop-map-detail', 'aria-live': 'polite' },
      control('close', () => select(null), '×'),
      h('strong', null, detail.title || loopT('pano.node.untitled')),
      h(GraphDetails, { key: selected, node: detail, id: selected, subjectSlug, risk: risk.get(selected), verdict: mastery?.[selected] }),
      h('p', null, names(true) ? loopT('course.graph.prereq', { names: names(true) }) : loopT('course.graph.noPrereq')),
      names(false) ? h('p', null, loopT('map.next', { names: names(false) })) : null,
      control('learn', () => { if (full) toggle(); onOpen(selected); })) : null);
}

/* ── 冷启动：书架为空时，从零建一门科目 ────────────────────────────────────
   先分叉「有没有资料」：有资料的先读教材/课件/笔记并保留出处，没有的按目标搭框架。
   之后只问学什么、为什么学、现在的基础，以及什么时候考、每周能投入多少。建课本身不在这里做——
   写进学习画像、开一条 course-design 模式的会话，由它建科目目录与课程框架（节点与前置顺序），
   回到这里刷新就能读到第一节。盘问口径是自适应的：已答的不再问，前置基础、配套项目、
   实验载体边学边补（见 `start-kickoff.js` 与 learning-system 的「新科目盘问」）。 */
function StartSubjectDialog({ open, busy, error, onClose, onSubmit }) {
  const [source, setSource] = useState('scratch');
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [base, setBase] = useState('');
  const [materials, setMaterials] = useState('');
  const [examDate, setExamDate] = useState('');
  const [hours, setHours] = useState('');
  const [style, setStyle] = useState('auto');
  const [sync, setSync] = useState(false);
  const hints = { auto: 'autoTip', examples: 'exampleTip', guided: 'guidedTip', project: 'projectTip', exam: 'examTip' };
  useEffect(() => {
    if (!open) return undefined;
    const onKey = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  const withMaterial = source === 'material';
  const submit = event => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    onSubmit({ name, goal, base, examDate, hours, source, sync,
      approach: style === 'auto' ? '' : loopT('setup.' + hints[style]), materials: withMaterial ? materials : '' });
  };
  return h('div', { className: 'loop-flag-overlay', role: 'presentation' },
    h('form', { className: 'loop-start-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-start-title', onSubmit: submit },
      h('div', { className: 'loop-flag-head' },
        h('div', null, h('p', { className: 'loop-kicker' }, loopT('course.start.kicker')), h('h2', { id: 'loop-start-title' }, loopT('course.start.title'))),
        h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('course.start.close'), onClick: onClose }, h(Icon, { name: 'close', size: 20 }))),
      h('p', { className: 'loop-start-lead' }, withMaterial ? loopT('course.start.leadMaterial') : loopT('course.start.lead')),
      h('div', { className: 'loop-start-modes', role: 'radiogroup', 'aria-label': loopT('course.start.sourceAria') },
        ['scratch', 'material'].map(id => h('button', {
          key: id, type: 'button', role: 'radio',
          'aria-checked': source === id ? 'true' : 'false',
          className: 'loop-start-mode' + (source === id ? ' is-on' : ''),
          onClick: () => setSource(id),
        },
          h(Icon, { name: id === 'material' ? 'notes' : 'courses', size: 16 }),
          h('span', null,
            h('strong', null, loopT(id === 'material' ? 'course.start.sourceMaterial' : 'course.start.sourceScratch')),
            h('em', null, loopT(id === 'material' ? 'course.start.sourceMaterialHint' : 'course.start.sourceScratchHint')))))),
      h('label', { className: 'loop-field' },
        h('span', null, loopT('course.start.name')),
        h('input', { value: name, autoFocus: true, maxLength: 60, placeholder: loopT('course.start.namePh'), onChange: event => setName(event.target.value) })),
      withMaterial ? h('label', { className: 'loop-field' },
        h('span', null, loopT('course.start.materials')),
        h('textarea', { className: 'loop-field-area', rows: 3, maxLength: 400, value: materials, placeholder: loopT('course.start.materialsPh'), onChange: event => setMaterials(event.target.value) })) : null,
      h('label', { className: 'loop-field' },
        h('span', null, loopT('course.start.goal')),
        h('input', { value: goal, maxLength: 160, placeholder: loopT('course.start.goalPh'), onChange: event => setGoal(event.target.value) })),
      h('label', { className: 'loop-field' },
        h('span', null, loopT('setup.style')),
        h('select', { value: style, onChange: e => setStyle(e.target.value) },
          Object.keys(hints).map(id => h('option', { key: id, value: id }, loopT('setup.' + id)))),
        h('small', { className: 'loop-start-help' }, loopT('setup.' + hints[style]))),
      h('details', null, h('summary', null, loopT('setup.optional')),
      h('label', { className: 'loop-field' },
        h('span', null, loopT('course.start.base')),
        h('input', { value: base, maxLength: 200, placeholder: loopT('course.start.basePh'), onChange: event => setBase(event.target.value) })),
      h('div', { className: 'loop-field-row' },
        h('label', { className: 'loop-field' },
          h('span', null, loopT('today.profile.examOptional')),
          h('input', { type: 'date', value: examDate, onChange: event => setExamDate(event.target.value) })),
        h('label', { className: 'loop-field' },
          h('span', null, loopT('course.start.hours')),
          h('input', { type: 'number', min: '0', max: '80', step: '1', value: hours, placeholder: loopT('course.start.hoursPh'), onChange: event => setHours(event.target.value) })))),
      goal.trim() || examDate ? h('label', { className: 'loop-start-sync' },
        h('input', { type: 'checkbox', checked: sync, onChange: e => setSync(e.target.checked) }),
        h('span', null, loopT('setup.sync'))) : null,
      h('small', { className: 'loop-start-help' }, loopT('setup.host')),
      error ? h(InlineNotice, { tone: 'error' }, error) : null,
      h('div', { className: 'loop-flag-actions' },
        h('button', { type: 'submit', className: 'loop-btn loop-btn-primary', disabled: busy }, busy ? loopT('course.start.submitting') : loopT('course.start.submit'), h(Icon, { name: 'arrow', size: 18 })),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: onClose, disabled: busy }, loopT('course.start.cancel')))));
}

/* 划词工具条：正文里选中一段，就地决定「解释 / 出题 / 存笔记」。
   fixed 定位（祖先没有 transform，见 .loop-reader），滚动或按键就收起。 */
const LESSON_ACTIONS = [
  { id: 'explain', labelKey: 'course.selection.explain', icon: 'courses' },
  { id: 'quiz', labelKey: 'course.selection.quiz', icon: 'target' },
  { id: 'note', labelKey: 'course.selection.note', icon: 'notes' },
];

function LessonSelectionBar({ selection, busy, error, onAction, onDismiss }) {
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') onDismiss(); };
    const hide = () => onDismiss();
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('scroll', hide, true); window.removeEventListener('resize', hide); };
  }, [onDismiss]);
  return h('div', { className: 'loop-selbar', role: 'toolbar', 'aria-label': loopT('course.selection.aria'), style: { top: selection.top + 'px', left: selection.left + 'px' } },
    LESSON_ACTIONS.map(action => h('button', {
      key: action.id, type: 'button', className: 'loop-selbar-btn', disabled: Boolean(busy),
      onMouseDown: event => event.preventDefault(), onClick: () => onAction(action.id),
    }, h(Icon, { name: action.icon, size: 15 }), busy === action.id ? loopT('course.selection.busy') : loopT(action.labelKey))),
    error ? h('span', { className: 'loop-selbar-error', role: 'alert' }, error) : null);
}

/* 建课 / 划词追问之后的那张回执：会话真的开了、笔记真的写了，再给一个去的入口。 */
function LessonOutcomeSheet({ state, onClose, onOpenSession, onOpenNote }) {
  useEffect(() => {
    if (!state) return undefined;
    const onKey = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state, onClose]);
  if (!state) return null;
  const isNote = state.kind === 'note';
  return h('div', { className: 'loop-flag-overlay', role: 'presentation' },
    h('section', { className: 'loop-flag-panel', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'loop-outcome-title' },
      h('div', { className: 'loop-flag-head' },
        h('div', null,
          h('p', { className: 'loop-kicker' }, isNote ? loopT('course.receipt.noteKicker') : loopT('course.receipt.sessionKicker')),
          h('h2', { id: 'loop-outcome-title' }, isNote ? loopT('course.receipt.noteTitle') : loopT('course.receipt.sessionTitle'))),
        h('button', { type: 'button', className: 'loop-icon-btn', 'aria-label': loopT('course.receipt.close'), onClick: onClose }, h(Icon, { name: 'close', size: 20 }))),
      h('p', { className: 'loop-coach-lead' },
        isNote
          ? h(React.Fragment, null, loopT('course.receipt.titleLabel'), h('strong', null, state.title || loopT('course.receipt.untitledExcerpt')), loopT('course.receipt.noteLead'))
          : h(React.Fragment, null, loopT('course.receipt.sessionCreated', { name: state.title ? loopT('course.receipt.sessionName', { title: state.title }) : loopT('course.receipt.sessionUntitled') }), state.lead || loopT('course.receipt.sessionBody'))),
      h('div', { className: 'loop-flag-actions' },
        isNote
          ? h('button', { type: 'button', className: 'loop-btn loop-btn-primary', autoFocus: true, onClick: () => { onClose(); if (onOpenNote && state.noteId) onOpenNote(state.noteId); } }, h(Icon, { name: 'notes', size: 18 }), loopT('course.receipt.openNote'))
          : h('button', { type: 'button', className: 'loop-btn loop-btn-primary', autoFocus: true, onClick: () => { onClose(); if (onOpenSession) onOpenSession(state.sessionId); } }, h(Icon, { name: 'send', size: 18 }), loopT('course.receipt.openSession')),
        h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: onClose }, isNote ? loopT('course.receipt.done') : loopT('course.receipt.later')))));
}

/* 右栏 AI 导师：带着「现在学的是哪一节」随手追问，答完回正文继续。
   不新开一套工具面，仍走同一条 session 路由；只是把本节标题与节点 id 写进开场白，
   导师因此能直接读这一节原文，而不是从零猜上下文。 */
const TUTOR_ACTIONS = [
  { id: 'socratic', labelKey: 'guide.socratic', promptKey: 'guide.socraticPrompt', icon: 'courses' },
  { id: 'visual', labelKey: 'course.build.visual', promptKey: 'course.build.visualPrompt', icon: 'target' },
  { id: 'again', labelKey: 'course.tutor.explain', promptKey: 'course.tutor.promptAgain', icon: 'refresh' },
  { id: 'example', labelKey: 'course.tutor.example', promptKey: 'course.tutor.promptExample', icon: 'flag' },
  { id: 'nudge', labelKey: 'course.tutor.nudge', promptKey: 'course.tutor.promptNudge', icon: 'target' },
];

function LessonTutorPanel({ draftKey, nodeTitle, busy, error, onAsk }) {
  const [text, setText] = useState(() => deskDrafts.read(draftKey));
  const submit = event => {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    Promise.resolve(onAsk(value)).then(ok => {
      if (!ok) return;
      deskDrafts.sent(draftKey,value);
      setText(current => current.trim() === value ? '' : current);
    });
  };
  return h('section', { className: 'loop-tutor', 'aria-label': loopT('course.tutor.title') },
    h('header', { className: 'loop-tutor-head' },
      h('span', { className: 'loop-tutor-mark' }, h(Icon, { name: 'target', size: 15 })),
      h('div', { className: 'loop-tutor-who' },
        h('strong', null, loopT('course.tutor.title')),
        h('span', null, nodeTitle))),
    h('p', { className: 'loop-tutor-note' }, loopT('course.tutor.lead')),
    h('div', { className: 'loop-tutor-actions' }, TUTOR_ACTIONS.map(action => h('button', {
      key: action.id, type: 'button', className: 'loop-tutor-action', disabled: Boolean(busy),
      onClick: () => onAsk(loopT(action.promptKey)),
    }, h(Icon, { name: action.icon, size: 15 }), loopT(action.labelKey)))),
    h('form', { className: 'loop-tutor-form', onSubmit: submit },
      h('textarea', {
        rows: 2, maxLength: 600, value: text, placeholder: loopT('course.tutor.askPh'),
        'aria-label': loopT('course.tutor.askPh'), onChange: event => { deskDrafts.write(draftKey,event.target.value); setText(event.target.value); },
      }),
      h('button', { type: 'submit', className: 'loop-btn loop-btn-primary loop-btn-sm', disabled: Boolean(busy) || !text.trim() },
        busy ? loopT('course.tutor.busy') : loopT('course.tutor.send'), h(Icon, { name: 'send', size: 15 }))),
    error ? h('p', { className: 'loop-tutor-error', role: 'alert' }, error) : null);
}

/* 闭卷复述：读到这里，先不看正文写一两句，再自评三档。
   只写复述事件（独立证据），不改客观题队列、不改课程进度，也不做机器判分。 */
const RECALL_CHOICES = [
  { value: 'good', labelKey: 'course.recall.good', hintKey: 'course.recall.goodHint' },
  { value: 'hard', labelKey: 'course.recall.hard', hintKey: 'course.recall.hardHint' },
  { value: 'again', labelKey: 'course.recall.again', hintKey: 'course.recall.againHint' },
];
const RECALL_MIN = 20;
const RECALL_MAX = 600;

function recallGradeText(value) {
  const hit = RECALL_CHOICES.find(choice => choice.value === value);
  return hit ? loopT(hit.labelKey) : loopT('course.recall.recorded');
}

function LessonRecallPanel({ area, subjectSlug, nodeId, nodeTitle, onGoToday, onSaved }) {
  const [record, setRecord] = useState(null);
  const [saved, setSaved] = useState(null);
  const [viewError, setViewError] = useState('');
  const [text, setText] = useState('');
  const [grade, setGrade] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const opRef = useRef(null);
  const ready = Boolean(subjectSlug && nodeId);
  const len = [...text.trim()].length;
  const last = saved || (record && record.last) || null;

  useEffect(() => {
    let stale = false;
    setRecord(null); setSaved(null); setViewError(''); setText(''); setGrade(''); setError(''); opRef.current = null;
    if (!subjectSlug || !nodeId) return undefined;
    loopCall('recall', { op: 'view', area, subjectSlug, nodeId })
      .then(data => { if (!stale) setRecord(data || {}); })
      .catch(err => { if (!stale) setViewError(errorText(err)); });
    return () => { stale = true; };
  }, [area, subjectSlug, nodeId]);

  const loading = ready && !record && !viewError;
  const writable = !saved && ready && !viewError && Boolean(record) && record.available !== false;

  const submit = async () => {
    if (busy || len < RECALL_MIN || !grade) return;
    if (!opRef.current) opRef.current = uid();
    setBusy(true); setError('');
    try {
      const result = await loopCall('recall', { op: 'submit', operationId: opRef.current, area, subjectSlug, nodeId, text: text.trim(), grade });
      opRef.current = null; setSaved(result || null); setText(''); setGrade('');
      onSaved();
    } catch (err) {
      setError(errorText(err));
      if (err instanceof LoopClientError && err.status >= 400 && err.status < 500) opRef.current = null;
    } finally { setBusy(false); }
  };

  return h('section', { className: 'loop-reader-foot loop-recall', 'aria-labelledby': 'loop-recall-title' },
    h('div', { className: 'loop-recall-head' },
      h('div', null,
        h('strong', { id: 'loop-recall-title', tabIndex: -1 }, loopT('course.recall.title')),
        h('p', null, loopT('course.recall.lead'))),
      last ? h('span', { className: 'loop-recall-last' }, loopT('course.recall.last', { when: relativeText(last.at), grade: recallGradeText(last.grade) })) : null),
    loading ? h('p', { className: 'loop-recall-note' }, loopT('course.recall.loading')) : null,
    viewError ? h('p', { className: 'loop-recall-error', role: 'alert' }, viewError) : null,
    writable ? h(React.Fragment, null,
      h('label', { className: 'loop-recall-field' },
        h('span', { className: 'loop-sr-only' }, loopT('course.recall.aria', { title: nodeTitle })),
        h('textarea', {
          className: 'loop-recall-text', rows: 3, maxLength: RECALL_MAX, value: text, disabled: busy,
          placeholder: loopT('course.recall.placeholder'),
          onChange: event => setText(event.target.value),
        })),
      h('div', { className: 'loop-recall-meta' },
        h('span', { className: len < RECALL_MIN ? 'is-short' : '' }, len < RECALL_MIN ? loopT('course.recall.short', { count: RECALL_MIN - len, min: RECALL_MIN }) : loopT('course.recall.count', { len, max: RECALL_MAX })),
        h('span', null, loopT('course.recall.noScore'))),
      h('div', { className: 'loop-recall-grades', role: 'radiogroup', 'aria-label': loopT('course.recall.gradesAria') },
        RECALL_CHOICES.map(choice => h('button', {
          key: choice.value, type: 'button', role: 'radio', 'aria-checked': grade === choice.value,
          className: 'loop-recall-grade' + (grade === choice.value ? ' is-selected' : ''), disabled: busy,
          onClick: () => setGrade(choice.value),
        }, h('strong', null, loopT(choice.labelKey)), h('small', null, loopT(choice.hintKey))))),
      error ? h('p', { className: 'loop-recall-error', role: 'alert' }, error) : null,
      h('div', { className: 'loop-recall-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary', disabled: busy || len < RECALL_MIN || !grade, onClick: submit },
          busy ? loopT('today.profile.saving') : loopT('course.recall.save'), busy ? null : h(Icon, { name: 'check', size: 18 })),
        h('button', { type: 'button', className: 'loop-btn loop-btn-text', disabled: busy, onClick: onGoToday }, loopT('course.goToday'))))
      : null,
    !writable && ready ? h(React.Fragment, null,
      saved ? h('p', { className: 'loop-recall-receipt', role: 'status' }, loopT('course.recall.saved', { when: dateTimeText(saved.dueAt) })) : null,
      !saved && last && last.dueAt ? h('p', { className: 'loop-recall-note' }, loopT('course.recall.next', { when: dateTimeText(last.dueAt) })) : null,
      !saved && last && last.text ? h('p', { className: 'loop-recall-quote' }, loopT('course.recall.lastText', { text: last.text })) : null,
      h('div', { className: 'loop-recall-actions' },
        h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: onGoToday }, loopT('course.goToday'), h(Icon, { name: 'arrow', size: 18 }))))
      : null);
}

function CoursesView({ ctx, hostKit, active = true, checking = false, onGoToday, onLessonCheck, area = '', courseIntent = null, onOpenSession = null, onOpenNote = null, refreshSignal = 0 }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);
  // 顶栏「刷新当前页」：只重读课程书架与当前科目，不动已打开的节点选择
  useEffect(() => { if (refreshSignal) setRefreshTick(n => n + 1); }, [refreshSignal]);
  const [subjectSlug, setSubjectSlug] = useState(null);
  const [nodeId, setNodeId] = useState(null);
  const [copied, setCopied] = useState(false);
  const [view, setView] = useState('list');
  const [weakSkills, setWeakSkills] = useState(null);
  // 图谱与课节共用宿主报告。刷新只替换投影，不改课程进度或复述草稿。
  const [masterySnapshot, setMasterySnapshot] = useState(null);
  const [masteryRevision, setMasteryRevision] = useState(0);
  const [intentNotice, setIntentNotice] = useState('');
  const [sideChoice, setSideChoice] = useState(null);
  const [wide, setWide] = useState(false);
  const sideOpen = sideChoice ?? wide;
  const [deskRequest, setDeskRequest] = useState(null);
  const [lessonChat, setLessonChat] = useState(null);
  const sideRef = useRef(null);
  const deskOrigin = useRef(null);
  const [autoPictures, setAutoPictures] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [startBusy, setStartBusy] = useState(false);
  const [startError, setStartError] = useState('');
  const [selection, setSelection] = useState(null);
  const [lessonBusy, setLessonBusy] = useState('');
  const [lessonError, setLessonError] = useState('');
  const [tutorBusy, setTutorBusy] = useState(false);
  const [tutorError, setTutorError] = useState('');
  const [depth, setDepth] = useState('standard');
  const [planBusy, setPlanBusy] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [sheet, setSheet] = useState(null);
  const mainRef = useRef(null);
  const railRef = useRef(null);
  const readerRef = useRef(null);
  const recallRef = useRef(null);
  const appliedIntentRef = useRef(null);
  const retriedIntentRef = useRef(null);
  const restoredRef = useRef(false);

  useEffect(() => {
    setData(null); setWeakSkills(null); setSubjectSlug(null); setNodeId(null); setCopied(false); setIntentNotice('');
    restoredRef.current = false;
  }, [area]);
  useEffect(() => {
    let stale = false;
    setLoading(true); setError('');
    readLibrary(area).then(body => {
      if (stale) return;
      setData(body && body.data !== undefined ? body.data : body);
      setWeakSkills(null);
      setLoading(false);
    }).catch(err => { if (!stale) { setError(errorText(err)); setLoading(false); } });
    return () => { stale = true; };
  }, [refreshTick, area]);

  // 从全景/今日带过来的课程跳转意图：只有加载出数据后才消费（nonce 变化才重放）。
  useEffect(() => {
    if (!data || !courseIntent || !courseIntent.nonce) return;
    if (appliedIntentRef.current === courseIntent.nonce) return;
    if (courseIntent.view === 'start') {
      appliedIntentRef.current = courseIntent.nonce; setStartError(''); setStartOpen(true); return;
    }
    if (loading) return;
    const list = Array.isArray(data.subjects) ? data.subjects : [];
    const target = courseIntent.subjectSlug ? list.find(s => s && s.slug === courseIntent.subjectSlug) : null;
    const targetNodes = target ? subjectNodes(target) : [];
    const hit = courseIntent.nodeId && targetNodes.find((n, i) => nodeKey(n, i) === courseIntent.nodeId);
    // 全景可能已刷新，但后台挂载的书架仍是建课前的版本。每次跳转至多重读一次。
    const missing = !target || (courseIntent.nodeId && (!hit || (!nodeHasLesson(hit) && courseIntent.view !== 'desk')));
    if (courseIntent.subjectSlug && missing && retriedIntentRef.current !== courseIntent.nonce) {
      retriedIntentRef.current = courseIntent.nonce;
      setIntentNotice(''); setRefreshTick(value => value + 1); return;
    }
    // 自动重读失败时，旧书架不能证明目标已不存在；等手动重试成功再消费跳转。
    if (missing && error && retriedIntentRef.current === courseIntent.nonce) return;
    appliedIntentRef.current = courseIntent.nonce;
    if (courseIntent.subjectSlug && !target) { setIntentNotice(loopT('course.intent.subjectMissing')); return; }
    if (target) setSubjectSlug(target.slug);
    if (courseIntent.view === 'graph' || courseIntent.view === 'list' || courseIntent.view === 'plan') setView(courseIntent.view);
    if (courseIntent.nodeId) {
      if (hit && (nodeHasLesson(hit) || courseIntent.view === 'desk')) {
        setNodeId(courseIntent.nodeId); setIntentNotice('');
        if (target) coursePosWrite(area, target.slug, courseIntent.nodeId);
      }
      else if (hit) { setNodeId(null); setIntentNotice(loopT('course.intent.nodeNoLesson')); }
      else { setNodeId(null); setIntentNotice(loopT('course.intent.nodeMissing')); }
    } else {
      setNodeId(null); setIntentNotice('');
    }
    setCopied(false);
    if (mainRef.current) mainRef.current.scrollTop = 0;
  }, [data, loading, error, courseIntent && courseIntent.nonce]);

  // 课程页续读：数据就绪、没有外部跳转意图时，恢复当前学习区上次打开的科目与课节。
  // 优先级：courseIntent > 已保存的位置 > 第一个科目；失效节点只回落科目概览，不弹提示。
  useEffect(() => {
    if (!data || loading || courseIntent || restoredRef.current) return;
    restoredRef.current = true;
    const saved = coursePosRead(area);
    if (!saved) return;
    const list = Array.isArray(data.subjects) ? data.subjects : [];
    const target = list.find(s => s && s.slug === saved.subjectSlug);
    if (!target) return;
    const targetNodes = subjectNodes(target);
    const hit = targetNodes.find((n, i) => nodeKey(n, i) === saved.nodeId);
    const readableNode = hit && nodeHasLesson(hit) ? saved.nodeId : null;
    setSubjectSlug(current => current ?? target.slug);
    setNodeId(current => current ?? readableNode);
  }, [data, loading, area, courseIntent]);

  const subjects = Array.isArray(data && data.subjects) ? data.subjects : [];
  const subject = subjects.find(s => s && s.slug === subjectSlug) || subjects[0] || null;
  const nodes = subjectNodes(subject);
  // 节点编号只在科目内唯一；原科目暂不可读时不能错开其他科目的同号课节。
  const node = subject && subject.slug === subjectSlug ? nodes.find((n, i) => nodeKey(n, i) === nodeId) || null : null;
  const nodeIndex = node ? nodes.indexOf(node) : -1;
  const nextNode = nodeIndex >= 0 ? nodes[nodeIndex + 1] || null : null;
  const quizzes = node ? lessonQuizzes(node) : [];
  // 课程单元状态条的四格：正文长度、题与作答、证据、来源。算术在 unit-summary.js
  const unit = node
    ? unitSummary({ node, lessonText: nodeLessonSource(node), quizCount: quizzes.length, resourcesGap: subject && subject.resources_gap, cards: lessonCardCount(node) })
    : null;
  const unreadable = Array.isArray(data && data.unreadable) ? data.unreadable : [];
  const graphWeak = useMemo(() => {
    if (!Array.isArray(weakSkills)) return null;
    const slug = subject && subject.slug;
    return weakSkills.filter(w => w && (!w.subjectSlug || !slug || w.subjectSlug === slug));
  }, [weakSkills, subject]);
  useEffect(() => {
    if (view !== 'graph' || !data || weakSkills) return;
    let stale = false;
    loopCall('overview').then(body => { if (!stale) setWeakSkills(Array.isArray(body && body.weakSkills) ? body.weakSkills : []); })
      .catch(() => { if (!stale) setWeakSkills([]); });
    return () => { stale = true; };
  }, [view, weakSkills, area, data]);
  const learnedCount = nodes.filter(n => /已学完|已掌握/.test(courseStatus(n))).length;
  const learningCount = nodes.filter(n => /学习中/.test(courseStatus(n))).length;
  const idleCount = Math.max(0, nodes.length - learnedCount - learningCount);
  const learnedPercent = nodes.length ? Math.round((learnedCount / nodes.length) * 100) : 0;
  // 资源清单覆盖率：宿主算好挂进 payload（与 deepstudy_validate_resources 同一份算术）。
  // 这里只负责显示——无来源/膨胀/未标服务都是提示，不是阻断。
  const sourceGap = (subject && subject.resources_gap) || null;
  const hasSourceGap = !!sourceGap && (!sourceGap.present
    || sourceGap.missing.length > 0 || sourceGap.overLimit || sourceGap.unmarked > 0);
  // 左栏节点树：按前置依赖分层（第 N 层），与科目页左栏的目录一致。
  const nodeLayers = useMemo(() => subject ? loopGraphLayout(nodes) : null, [subject, nodes]);
  const lessonNumbers = useMemo(() => new Map(nodes.map((item, index) => [item, lessonNumber(item, index)])), [nodes]);
  const activeNodeKey = node ? nodeKey(node, nodes.indexOf(node)) : '';
  // 阅读留痕：停在这一节 ≥30 秒且读到 80%（或正文短于一屏）才记一条 `lesson.read`。
  // 服务端按「课程 + 节点 + 当天」去重，所以刷新、来回切换都只会留一条；它不给分、不改进度。
  const activeSubjectSlug = plainValue(subject && subject.slug);
  const scope = deskLessonScope(data?.workspace || area, subject, node);
  const deskKey = JSON.stringify([scope.area,activeSubjectSlug,activeNodeKey]);
  // Resize only the directory scroll position, never the lesson or the host page.
  useEffect(() => {
    const rail = railRef.current;
    if (!active || !rail) return;
    const reveal = () => {
      const item = rail.querySelector(node ? '.loop-rail-node.is-active' : '.loop-subject-btn.is-active');
      if (!item || !item.getClientRects().length) return;
      const box = item.getBoundingClientRect(), bounds = rail.getBoundingClientRect();
      if (box.left < bounds.left || box.right > bounds.right) rail.scrollLeft += box.left - bounds.left - (rail.clientWidth - box.width) / 2;
      if (box.top < bounds.top || box.bottom > bounds.bottom) rail.scrollTop += box.top - bounds.top - (rail.clientHeight - box.height) / 2;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(rail);
    return () => observer.disconnect();
  }, [active, subject, node]);
  const resumeNode = !node && deskContinueNode(nodes,courseStatus);
  const primaryNode = resumeNode || (!node && nodes.find(nodeHasLesson));
  const readable = nodeHasLesson(node);
  const lessonArea = area || scope.area;
  const needsMastery = active && !checking && !!activeSubjectSlug && (readable || (!node && view === 'graph'));
  const masteryRequest = useMemo(() => needsMastery ? { area: lessonArea, subject, node } : null,
    [needsMastery, lessonArea, subject, node, masteryRevision]);
  useEffect(() => {
    if (masteryRequest) return requestCourseMastery(masteryRequest, setMasterySnapshot);
  }, [masteryRequest]);
  const masteryLoading = !!masteryRequest && masterySnapshot?.request !== masteryRequest;
  const masteryMap = courseMasteryFor(masterySnapshot, subject);
  const lessonReport = masteryRequest && !masteryLoading ? masteryMap?.[activeNodeKey] : null;
  const refreshMastery = useCallback(() => setMasteryRevision(value => value + 1), []);
  useEffect(() => {
    const main = mainRef.current;
    if (!active || checking || !main) return;
    const measure = () => { if (main.clientWidth > 0) setWide(main.clientWidth >= 772); };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    return () => observer.disconnect();
  }, [active,checking,Boolean(data)]);
  useEffect(() => {
    const token = {key:deskKey};
    deskOrigin.current = token;
    setLessonChat(null); setDeskRequest(null); setTutorError(''); setLessonError('');
    setTutorBusy(false); setLessonBusy(''); setSelection(null);
    return () => { deskOrigin.current = null; };
  }, [deskKey]);
  const revealDesk = tool => {
    setSideChoice(true); setDeskRequest({tool});
    requestAnimationFrame(() => {
      const side = sideRef.current;
      if (side && (!wide || side.getBoundingClientRect().bottom < 0)) side.scrollIntoView({block:'nearest'});
    });
  };
  const showChat = (id,origin,unsent='') => {
    if (!id) return;
    deskRememberSession(scope,id);
    if (!origin || deskOrigin.current !== origin) return;
    setLessonChat({id,unsent,key:deskKey}); setSelection(null); revealDesk('chat');
  };
  const readTrace = useRef({ key: '', ms: 0, sent: false, last: 0 });
  useEffect(() => {
    const key = activeNodeKey;
    readTrace.current = { key, ms: 0, sent: false, last: Date.now() };
    if (!key || !activeSubjectSlug || !active || checking || !readable) return undefined;
    const scroller = mainRef.current;
    const tick = () => {
      const state = readTrace.current;
      if (state.sent || state.key !== key) return;
      const nowMs = Date.now();
      const delta = Math.min(5000, Math.max(0, nowMs - state.last));
      state.last = nowMs;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const progress = deskReadProgress(scroller,active,readable);
      if (!progress) return;
      state.ms += delta;
      if (state.ms < 30000 || progress < 0.8) return;
      state.sent = true;
      loopCall('lesson-read', { area: lessonArea, subjectSlug: activeSubjectSlug, nodeId: key, activeMs: Math.round(state.ms) })
        .then(() => { if (readTrace.current === state) refreshMastery(); })
        .catch(() => { state.sent = false; });
    };
    const timer = setInterval(tick, 5000);
    return () => clearInterval(timer);
  }, [activeSubjectSlug, activeNodeKey, active, checking, readable, lessonArea, refreshMastery]);
  const navigateCourse = (slug, id) => {
    if (courseIntent) appliedIntentRef.current = courseIntent.nonce;
    if (id) coursePosWrite(area, slug, id);
    setSubjectSlug(slug); setNodeId(id); setCopied(false); setIntentNotice(''); setSelection(null);
    if (mainRef.current) mainRef.current.scrollTop = 0;
  };
  const chooseSubject = slug => navigateCourse(slug, null);
  const openNode = id => navigateCourse(subject.slug, id);
  const reinforce = item => {
    setSummaryOpen(false);
    const target = subjects.find(s => s.slug && s.slug === item?.subjectSlug);
    if (!target) { setIntentNotice(loopT('course.intent.subjectMissing')); return; }
    const found = subjectNodes(target).some(n => n.id && String(n.id) === item.nodeId);
    navigateCourse(target.slug, found ? item.nodeId : null);
    if (!found) setIntentNotice(loopT('course.intent.nodeMissing'));
  };
  const clearSelection = useCallback(() => setSelection(null), []);

  // 正文划词：选区落在这一节的正文里（或它包含的节点）才弹工具条；滚动/按键在工具条组件里收起。
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    if (!node || !active) { setSelection(null); return undefined; }
    const readSelection = event => {
      if (event.target?.closest?.('.loop-selbar')) return;
      const host = readerRef.current;
      if (!host) return;
      let range = null;
      let excerpt = null;
      try {
        const current = window.getSelection();
        if (current && current.rangeCount && !current.isCollapsed) {
          range = current.getRangeAt(0);
          if (host.contains(range.commonAncestorContainer)) excerpt = lessonSelectionSnapshot(current);
        }
      } catch { return; }
      if (!range || !excerpt) { setSelection(null); return; }
      const rect = range.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) { setSelection(null); return; }
      setLessonError('');
      setSelection({
        ...excerpt,
        top: Math.max(64, rect.top - 10),
        left: Math.min(Math.max(rect.left + rect.width / 2, 140), (window.innerWidth || 1024) - 140),
      });
    };
    document.addEventListener('mouseup', readSelection);
    document.addEventListener('keyup', readSelection);
    return () => { document.removeEventListener('mouseup', readSelection); document.removeEventListener('keyup', readSelection); };
  }, [activeNodeKey,activeSubjectSlug,active]);

  // 先启动课程会话，仅在用户勾选后同步画像。
  // 会话带 course-design 模式：建课协议（诊断→大纲→逐节）随之注入，开场那一轮就生效。
  const startSubject = async input => {
    if (startBusy) return;
    const name = String(input && input.name || '').trim();
    if (!name) { setStartError(loopT('course.start.errName')); return; }
    const goal = String(input.goal || '').trim();
    const examDate = String(input.examDate || '').trim();
    const hours = String(input.hours || '').trim();
    const base = String(input.base || '').trim();
    const materials = String(input.materials || '').trim();
    const source = input.source === 'material' ? 'material' : 'scratch';
    if (source === 'material' && !materials) { setStartError(loopT('setup.missing')); return; }
    setStartBusy(true); setStartError('');
    try {
      const { data, profileFailed } = await startCourseSession(loopCall,
        { name, goal, base, examDate, hours, source, materials, approach: input.approach, sync: input.sync },
        loopT('course.start.titlePrefix'), area, learnerTimeZone());
      setStartOpen(false);
      setSheet({ kind: 'session', sessionId: data.sessionId, title: data.title || name, lead: profileFailed ? loopT('setup.failed') : loopT('course.start.sessionLead') });
      setRefreshTick(n => n + 1);
    } catch (error) { setStartError(errorText(error)); }
    finally { setStartBusy(false); }
  };

  // 划词三件事：解释 / 出题都交给同一条学习会话（带这一节的节点 id），存笔记直接写进笔记数据域。
  const runLessonAction = async actionId => {
    if (!selection || !node || lessonBusy || tutorBusy) return;
    const origin = deskOrigin.current;
    const quote = selection.text;
    const subjectName = plainValue(subject && subject.name);
    const nodeTitle = plainValue(node.title) || loopT('course.lesson.untitled');
    const nodeIdentifier = node.id ? String(node.id).trim() : '';
    setLessonBusy(actionId); setLessonError('');
    try {
      if (actionId === 'note') {
        const markdown = selection.noteText.split('\n').map(line => '> ' + line).join('\n')
          + '\n\n' + loopT('course.selection.quoteSource', { subject: subjectName || loopT('pano.subject.course'), node: nodeTitle });
        const resource = { id: 'note-' + uid().toLowerCase().replace(/[^a-z0-9-]/g, ''), type: 'note', title: loopT('course.selection.excerptTitle', { node: nodeTitle }).slice(0, 60), markdown };
        const association = deskNoteAssociation(scope);
        if (association) resource.associations = [association];
        const body = await notesApi({ operation: 'resource', resource, expectedVersion: null });
        deskNoteBook.received(body);
        publishDeskNote(body);
        if (deskOrigin.current !== origin) return;
        clearSelection();
        setSheet({ kind: 'note', noteId: (body && body.resource ? body.resource.id : resource.id), title: (body && body.resource ? body.resource.title : resource.title) });
        return;
      }
      const head = actionId === 'quiz'
        ? loopT('course.selection.quizPrompt', { subject: subjectName || loopT('pano.subject.course'), node: nodeTitle })
        : loopT('course.selection.explainPrompt', { subject: subjectName || loopT('pano.subject.course'), node: nodeTitle });
      const lines = [head, '', loopT('course.selection.quoteLabel'), quote];
      if (nodeIdentifier) lines.push('', loopT('course.selection.nodeIdNote', { id: nodeIdentifier }));
      const data = await loopCall('session', {
        op: 'start', preset: 'learning', area:scope.area, subjectSlug:scope.subjectSlug, lesson:node.lesson, subject: subjectName || undefined, node: nodeTitle,
        ...(nodeIdentifier ? { nodeId: nodeIdentifier } : {}),
        titlePrefix: actionId === 'quiz' ? loopT('course.selection.titlePrefixQuiz') : loopT('course.selection.titlePrefixExplain'),
        kickoff: lines.join('\n'),
      });
      showChat(data.sessionId,origin);
    } catch (error) {
      if (error.body?.sessionId) showChat(error.body.sessionId,origin,quote);
      else if (deskOrigin.current === origin) setLessonError(errorText(error));
    } finally { if (deskOrigin.current === origin) setLessonBusy(''); }
  };
  // 右栏导师：同一套 session 路由，开场白带上本节标题与节点 id，所以它能读到这一节原文。
  const askTutor = async question => {
    if (!node || tutorBusy || lessonBusy) return;
    const origin = deskOrigin.current;
    const asked = String(question || '').trim();
    if (!asked) return;
    const subjectName = plainValue(subject && subject.name);
    const nodeTitle = plainValue(node.title) || loopT('course.lesson.untitled');
    const nodeIdentifier = node.id ? String(node.id).trim() : '';
    const lines = [loopT('course.tutor.context', { subject: subjectName || loopT('pano.subject.course'), node: nodeTitle }), asked];
    if (nodeIdentifier) lines.push('', loopT('course.selection.nodeIdNote', { id: nodeIdentifier }));
    setTutorBusy(true); setTutorError('');
    try {
      const data = await loopCall('session', {
        op: 'start', preset: 'learning', area:scope.area, subjectSlug:scope.subjectSlug, lesson:node.lesson, subject: subjectName || undefined, node: nodeTitle,
        ...(nodeIdentifier ? { nodeId: nodeIdentifier } : {}),
        titlePrefix: loopT('course.tutor.titlePrefix'),
        kickoff: lines.join('\n'),
      });
      showChat(data.sessionId,origin);
      return true;
    } catch (error) {
      if (error.body?.sessionId) showChat(error.body.sessionId,origin,asked);
      else if (deskOrigin.current === origin) { setTutorError(errorText(error)); revealDesk('chat'); }
      return false;
    } finally { if (deskOrigin.current === origin) setTutorBusy(false); }
  };

  // 课程规划：调整大纲与开始第一节都开 course-design 会话，由它改文件 / 写正文，
  // 页面刷新后按文件重读——客户端不直接写任何课程文件。
  const outlineDigest = () => nodes.slice(0, 80)
    .map((item, i) => `${plainValue(item.number) || i + 1} ${plainValue(item.title) || loopT('pano.node.untitled')}（${plainValue(item.kind) || '概念'}）`)
    .join('\n');
  const adjustOutline = async request => {
    if (planBusy) return;
    const asked = String(request || '').trim();
    if (!asked) return;
    const subjectName = plainValue(subject && subject.name);
    const lines = [loopT('course.plan.adjustPrompt', { subject: subjectName || loopT('pano.subject.course') }), asked];
    const digest = outlineDigest();
    if (digest) lines.push('', loopT('course.plan.adjustOutline'), digest);
    lines.push('', loopT('course.plan.adjustRule'));
    setPlanBusy(true); setIntentNotice('');
    try {
      const data = await loopCall('session', {
        op: 'start', preset: 'learning', mode: 'course-design',
        subject: subjectName || undefined, titlePrefix: loopT('course.plan.adjustPrefix'), kickoff: lines.join('\n'),
      });
      setSheet({ kind: 'session', sessionId: data.sessionId, title: data.title, lead: loopT('course.plan.adjustLead') });
      setRefreshTick(n => n + 1);
    } catch (error) { setIntentNotice(errorText(error)); }
    finally { setPlanBusy(false); }
  };
  const startFromPlan = async (target, supplement = false) => {
    if (!target) return;
    const key = nodeKey(target, nodes.indexOf(target));
    if (supplement !== true && nodeHasLesson(target)) { openNode(key); return; }
    if (planBusy) return;
    const subjectName = plainValue(subject && subject.name);
    const targetTitle = plainValue(target.title) || loopT('pano.node.untitled');
    const targetId = target.id != null ? String(target.id).trim() : '';
    const planScope = deskLessonScope(scope.area,subject,target);
    const lines = [loopT(supplement === true ? 'lesson.request' : 'course.plan.startPrompt', { subject: subjectName || loopT('pano.subject.course'), node: targetTitle })];
    const objective = plainValue(target.objective).trim();
    if (objective) lines.push(loopT('course.page.learn') + ' ' + objective.slice(0, 350));
    lines.push(loopT('lesson.prompt.' + depth), loopT('moment.guide'), loopT('lab.guide'), loopT('pictures.guide'));
    if (supplement === true) {
      const gaps = lessonGaps(nodeLessonSource(target), unit.total);
      if (gaps.length) lines.push(loopT('lesson.review') + ' ' + gaps.map(id => loopT('lesson.' + id)).join(', '));
    } else lines.push(loopT('course.build.guide'));
    if (targetId) lines.push('', loopT('course.selection.nodeIdNote', { id: targetId }));
    setPlanBusy(true); setIntentNotice('');
    try {
      const data = await loopCall('session', {
        op: 'start', preset: 'learning', mode: 'course-design', area:planScope.area, subjectSlug:planScope.subjectSlug, lesson:target.lesson,
        subject: subjectName || undefined, node: targetTitle,
        ...(targetId ? { nodeId: targetId } : {}),
        titlePrefix: loopT('course.plan.startPrefix'), kickoff: lines.join('\n'),
      });
      deskRememberSession(planScope,data.sessionId);
      setSheet({ kind: 'session', sessionId: data.sessionId, title: data.title, lead: loopT(supplement === true ? 'lesson.draftLead' : 'course.plan.startLead') });
      setRefreshTick(n => n + 1);
    } catch (error) { setIntentNotice(errorText(error)); }
    finally { setPlanBusy(false); }
  };

  // 右侧题目栏点一条：滚到正文里对应的那块随堂题标记。
  const jumpToQuiz = index => {
    if (typeof document === 'undefined') return;
    const el = document.getElementById('loop-quiz-' + index);
    if (!el || typeof el.scrollIntoView !== 'function') return;
    let behavior = 'smooth';
    try { if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) behavior = 'auto'; } catch { /* 用浏览器默认行为 */ }
    el.scrollIntoView({ block: 'center', behavior });
  };

  const copyLesson = async () => {
    if (!node) return;
    try { await navigator.clipboard.writeText(nodeLessonSource(node).replace(/^\uFEFF/, '')); setCopied(true); setTimeout(() => setCopied(false), 2200); } catch { setCopied(false); }
  };

  const recall = () => {
    const target = recallRef.current;
    const details = target?.closest('details');
    if (details) details.open = true;
    const focusTarget = target?.querySelector('.loop-recall-text:not(:disabled)') || target?.querySelector('#loop-recall-title');
    focusTarget?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  };
  const recap = node && h('div', { ref: recallRef }, h(LessonRecallPanel, { key: deskKey, area: lessonArea,
    subjectSlug: activeSubjectSlug, nodeId: activeNodeKey, nodeTitle: plainValue(node.title) || loopT('course.lesson.untitled'),
    onGoToday, onSaved: refreshMastery }));
  const objective = node && lessonObjective(node);
  const chat = lessonChat?.key === deskKey ? lessonChat : null;
  const practice = node && h('div', { className: 'loop-reader-side-quizzes' },
    h('div', { className: 'loop-reader-side-head' }, h('strong', null, loopT('course.page.sideTitle')), h('span', null, loopT('course.page.sideCount', { count: quizzes.length }))),
    h('p', { className: 'loop-reader-side-note' }, loopT(quizzes.length ? 'course.page.sideNote' : 'desk.noQuiz')),
    h('div', { className: 'loop-reader-side-list' }, quizzes.map((quiz, qi) => h('button', { key: 'quiz-' + qi, type: 'button', className: 'loop-quiz-link', onClick: () => jumpToQuiz(qi) },
      h('span', { className: 'loop-quiz-link-num', 'aria-hidden': 'true' }, String(qi + 1)),
      h('span', null, quiz.label || loopT('course.page.quizItem', { n: qi + 1 }), quiz.level ? h('em', null, quizLevelLabel(quiz.level)) : null)))),
    h('button',{type:'button',className:'loop-btn loop-btn-secondary',onClick:recall},loopT('desk.recall')));
  const refreshCourses = () => setRefreshTick(n => n + 1);
  if (!data && loading) return h('div', { className: 'loop-courses loop-state-page' }, h(Spinner, { label: loopT('course.page.loading') }));
  if (!data && error) return h('div', { className: 'loop-courses loop-state-page' }, h(InlineNotice, { tone: 'error' }, h('strong', null, loopT('course.page.loadFailed')), h('p', null, error)), h('button', { type: 'button', className: 'loop-btn loop-btn-primary', onClick: refreshCourses }, loopT('today.retry')));

  const refreshLabel = loopT(loading ? 'course.page.refreshing' : error ? 'today.retry' : subject ? 'course.page.refresh' : 'course.page.reread');
  const staleNotice = error ? h('p', { className: 'loop-course-stale', role: 'status' }, loopT('course.page.stale'), ' ', error) : null;
  const unreadableNotice = unreadable.length ? h('div', { className: 'loop-course-warning', role: 'status' }, h(Icon, { name: 'alert', size: 16 }), h('span', null, loopT('course.page.unreadable', { count: unreadable.length }))) : null;
  return h(React.Fragment, null,
    h('div', { className: 'loop-courses' + (node ? ' is-reading' : '') + (subject ? '' : ' is-empty') },
    // 空书架时不摆左栏：那里只有「开课 / 刷新」两条入口，和主区空状态重复，
    // 窄屏还会被压成一条通栏白条。让空状态卡一次性承接全部起步路径。
    subject ? h('aside', { ref: railRef, className: 'loop-course-rail', 'aria-label': loopT('course.page.railAria') },
      h('h1', null, loopT('course.page.railTitle')),
      h('p', { className: 'loop-course-rail-lead' }, loopT('course.page.railLead')),
      subjects.length ? h('nav', { className: 'loop-subject-nav', 'aria-label': loopT('course.page.subjectNavAria') }, subjects.map(s => {
        const count = subjectNodes(s).length;
        const isActive = subject && s.slug === subject.slug;
        return h('button', { key: s.slug || s.name, type: 'button', className: 'loop-subject-btn' + (isActive ? ' is-active' : ''), 'aria-current': isActive ? 'true' : undefined, onClick: () => chooseSubject(s.slug) },
          h('span', { className: 'loop-subject-btn-name' }, plainValue(s.name) || loopT('pano.subject.untitled')),
          h('span', { className: 'loop-subject-btn-meta' }, loopT('course.page.nodeCount', { count })),
          h(Icon, { name: 'chevron', size: 17 }));
      })) : null,
      h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-rail-new', onClick: () => { setStartError(''); setStartOpen(true); } }, h(Icon, { name: 'plus', size: 16 }), loopT('course.page.newSubject')),
      nodeLayers && nodeLayers.columns.length ? h('nav', { className: 'loop-rail-tree', 'aria-label': loopT('course.page.treeAria') },
        h('p', { className: 'loop-rail-tree-head' }, loopT('course.page.treeHead')),
        nodeLayers.columns.map((keys, layer) => keys.length ? h('div', { key: 'layer-' + layer, className: 'loop-rail-layer' },
          h('p', { className: 'loop-rail-layer-title' }, loopT('course.page.layer', { n: layer + 1 })),
          keys.map(key => {
            const item = nodeLayers.byId.get(key);
            if (!item) return null;
            const status = courseStatus(item);
            const active = activeNodeKey === key;
            const tone = /已学完|已掌握/.test(status) ? ' is-done' : /学习中/.test(status) ? ' is-learning' : '';
            return h('button', {
              key, type: 'button', className: 'loop-rail-node' + (active ? ' is-active' : ''), 'aria-current': active ? 'true' : undefined,
              title: `${plainValue(item.title) || loopT('pano.node.untitled')} · ${courseStatusLabel(status)}`, onClick: () => openNode(key),
            },
              h('span', { className: 'loop-rail-node-num', title: plainValue(item.number) }, lessonNumbers.get(item)),
              h('span', { className: 'loop-rail-node-title' }, plainValue(item.title) || loopT('pano.node.untitled')),
              nodeHasLesson(item) ? h('i', { className: 'loop-rail-node-dot' + tone, 'aria-hidden': 'true' }) : h('span', { className: 'loop-rail-node-tag' }, loopT('course.page.noLesson')));
          })) : null)) : null,
      staleNotice,
      h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm loop-course-refresh', disabled: loading, onClick: refreshCourses }, h(Icon, { name: 'refresh', size: 16 }), refreshLabel),
      unreadableNotice) : null,
    h('main', { className: 'loop-course-main' + (subject ? '' : ' is-empty'), ref: mainRef },
      intentNotice ? h('div', { className: 'loop-course-warning', role: 'status' }, h(Icon, { name: 'alert', size: 16 }), h('span', null, intentNotice)) : null,
      !subject ? h('div', { className: 'loop-course-empty' },
        h('span', { className: 'loop-course-empty-mark', 'aria-hidden': 'true' }, h(LoopMark, { size: 40 })),
        h('p', { className: 'loop-kicker' }, loopT('course.page.emptyKicker')),
        h('h2', null, loopT('course.page.emptyTitle')),
        h('p', { className: 'loop-course-empty-body' }, loopT('course.page.emptyBody')),
        h('ol', { className: 'loop-course-empty-steps' }, [1, 2, 3].map(n => h('li', { key: 'empty-step-' + n },
          h('span', { className: 'loop-course-empty-step-num', 'aria-hidden': 'true' }, String(n)),
          h('span', { className: 'loop-course-empty-step-text' },
            h('strong', null, loopT('course.page.emptyStep' + n + 'Title')),
            h('span', null, loopT('course.page.emptyStep' + n + 'Body')))))),
        unreadableNotice,
        staleNotice,
        h('div', { className: 'loop-course-empty-actions' },
          h('button', { type: 'button', className: 'loop-btn loop-btn-primary loop-btn-xl', onClick: () => { setStartError(''); setStartOpen(true); } }, h(Icon, { name: 'plus', size: 18 }), loopT('course.page.newSubject')),
          h('button', { type: 'button', className: 'loop-btn loop-btn-secondary loop-btn-xl', disabled: loading, onClick: refreshCourses },
            h('span', { className: loading ? 'loop-icon-spin' : '' }, h(Icon, { name: 'refresh', size: 17 })), refreshLabel)),
        h('p', { className: 'loop-course-empty-foot' }, loopT('course.page.emptyFoot')))
        : node ? h('article', { className: 'loop-reader' + (sideOpen ? ' is-side-open' : ''), 'aria-labelledby': 'loop-reader-title' },
          h('div', { className: 'loop-reader-top' },
            h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => chooseSubject(subject.slug) }, h(Icon, { name: 'back', size: 17 }), loopT('course.page.back', { subject: plainValue(subject.name) || loopT('pano.subject.course') })),
            h('div', { className: 'loop-reader-top-actions' },
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: () => setSummaryOpen(true) }, h(Icon, { name: 'target', size: 16 }), loopT('course.summary.open')),
              h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', 'aria-controls': sideOpen ? 'loop-lesson-desk' : undefined, 'aria-expanded': sideOpen ? 'true' : 'false', onClick: () => sideOpen ? setSideChoice(false) : revealDesk('chat') },
                h(Icon, { name: 'chat', size: 16 }),
                sideOpen ? loopT('course.page.sideHide') : loopT('course.page.sideShow', { count: quizzes.length })),
              readable ? h('button', { type: 'button', className: 'loop-btn loop-btn-text loop-btn-sm', onClick: copyLesson }, h(Icon, { name: copied ? 'check' : 'copy', size: 16 }), copied ? loopT('course.page.copied') : loopT('course.page.copy')) : null)),
          h('header', { className: 'loop-reader-head' },
            h('div', { className: 'loop-reader-meta' }, h(Pill, { tone: statusTone(courseStatus(node)) }, courseStatusLabel(courseStatus(node))),
              h('span', { title: plainValue(node.number) }, loopT('course.page.sectionNo', { n: lessonNumbers.get(node) })), node.kind ? h('span', null, plainValue(node.kind)) : null),
            h('h1', { id: 'loop-reader-title' }, plainValue(node.title) || loopT('pano.node.untitled')),
            objective ? h('p', { className: 'loop-reader-objective' }, h('span', null, loopT('course.page.learn')), objective) : null),
          unit && readable ? h(UnitStrip, {
            summary: unit,
            evidence: lessonCheckpoint(node, lessonReport) ? lessonReport : null,
            onRecall: recall,
          }) : null,
          h('div', { className: 'loop-reader-cols' },
            h('div', { className: 'loop-reader-body', ref: readerRef },
              readable ? h(LessonImageSearch, { key: activeSubjectSlug + '/' + activeNodeKey, auto: autoPictures, onAuto: setAutoPictures, onAsk: askTutor, title: plainValue(node.title) || '' }) : null,
              readable ? h(MarkdownView, { key: activeSubjectSlug + '/' + activeNodeKey, source: nodeLessonSource(node), onGoToday, readingBody: true, lessonPictures: true, onPictureAsk: askTutor, autoPictures })
                : h(LessonOutline, { node, busy: planBusy, onStart: startFromPlan, depth, change:setDepth, loading, onRefresh: refreshCourses }),
              readable ? h(LessonReview, { key:nodeKey(node, nodes.indexOf(node)), gaps:lessonGaps(nodeLessonSource(node), unit.total),
                busy:planBusy, onDraft:() => startFromPlan(node, true), depth, change:setDepth }) : null,
              readable ?
              h('p', { className: 'loop-reader-select-hint' }, loopT('course.page.selectHint')) : null),
            sideOpen && active ? h('aside', { id:'loop-lesson-desk', ref:sideRef, className: 'loop-reader-side', 'aria-label': loopT('course.page.sideAria') },
              chat?.unsent && h('div',{className:'loop-desk-error',role:'alert'},loopT('desk.notSent'),
                h('textarea',{readOnly:true,rows:2,value:chat.unsent,'aria-label':loopT('desk.notSent'),onFocus:e=>e.target.select()}),
                h('button',{type:'button',className:'loop-btn loop-btn-text loop-btn-sm',onClick:()=>setLessonChat({...chat,unsent:''})},loopT('pictures.close'))),
              h(LoopBoundary,{key:deskKey},h(StudyDesk,{ctx,hostKit,scope,sessionId:chat?.id,request:deskRequest,
                onOpenNote,onOpenSession:id=>typeof loopService(ctx,'sessions')?.list?.getSnapshot === 'function' ? studyAreaBringSession(ctx,id) : onOpenSession(id),practice,
                starter:h(LessonTutorPanel, { draftKey:deskKey, nodeTitle: plainValue(node.title) || loopT('course.lesson.untitled'), busy: tutorBusy || Boolean(lessonBusy), error: tutorError, onAsk: askTutor })}))) : null),
          h(LessonAcceptance, {
            node,
            nextNode,
            evidence: lessonReport,
            loading: masteryLoading,
            onRetry: refreshMastery,
            onCheck: onLessonCheck ? () => onLessonCheck({ area: lessonArea, subjectSlug: activeSubjectSlug, nodeId: activeNodeKey }) : null,
            onOpenNext: () => { if (nextNode) openNode(nodeKey(nextNode, nodes.indexOf(nextNode))); },
            onRecall: recall,
          }),
          readable ? recap : h('details', { className: 'loop-outline-recap', key: deskKey }, h('summary', null, loopT('course.accept.recall')), recap))
          : h('div', { className: 'loop-subject-overview' },
            h('header', { className: 'loop-subject-head' },
              h('h1', null, plainValue(subject.name) || loopT('pano.subject.untitled')),
              (subject.goal || subject.mission) ? h('p', { className: 'loop-subject-mission' }, plainValue(subject.goal || subject.mission)) : h('p', { className: 'loop-subject-mission' }, loopT('course.page.missionFallback')),
              h('div', { className: 'loop-subject-progress' },
                h('div', { className: 'loop-subject-progress-row' },
                  h('div', { className: 'loop-subject-bar', role: 'img', 'aria-label': loopT('course.page.progressAria', { learned: learnedCount, total: nodes.length }) }, h('span', { style: { width: learnedPercent + '%' } })),
                  h('span', { className: 'loop-subject-count' }, `${learnedCount} / ${nodes.length}`)),
                h('div', { className: 'loop-subject-chips' },
                  h('span', { className: 'loop-subject-chip' }, h('i', { 'aria-hidden': 'true' }), loopT('tier.new'), h('strong', null, String(idleCount))),
                  h('span', { className: 'loop-subject-chip is-learning' }, h('i', { 'aria-hidden': 'true' }), loopT('tier.learning'), h('strong', null, String(learningCount))),
                  h('span', { className: 'loop-subject-chip is-done' }, h('i', { 'aria-hidden': 'true' }), loopT('tier.learned'), h('strong', null, String(learnedCount))))),
              primaryNode ? h('button',{type:'button',className:'loop-btn loop-btn-primary loop-subject-continue', title: plainValue(primaryNode.title),
                onClick:()=>openNode(nodeKey(primaryNode,nodes.indexOf(primaryNode)))},
                h(Icon,{name:'courses',size:17}),h('strong',null,loopT(!resumeNode?'desk.review':!nodeHasLesson(primaryNode)?'desk.outline':learnedCount || learningCount?'desk.continue':'desk.begin')),
                h('span',null,plainValue(primaryNode.title)),h(Icon,{name:'arrow',size:16})) : null),
            // 资源清单覆盖率：虚线 chip = 提示，不是进度，也不是阻断
            hasSourceGap ? h('div', { className: 'loop-subject-chips loop-subject-source-chips', role: 'status', 'aria-label': loopT('course.page.sourceChipsAria') },
              !sourceGap.present ? h('span', { className: 'loop-subject-chip is-gap' }, h('i', { 'aria-hidden': 'true' }), loopT('course.source.listNotProduced')) : null,
              sourceGap.present && sourceGap.missing.length > 0 ? h('span', { className: 'loop-subject-chip is-gap', title: sourceGap.missing.join(loopT('common.listSep')) }, h('i', { 'aria-hidden': 'true' }), loopT('course.source.missing'), h('strong', null, String(sourceGap.missing.length))) : null,
              sourceGap.overLimit ? h('span', { className: 'loop-subject-chip is-gap' }, h('i', { 'aria-hidden': 'true' }), loopT('course.source.overLimit'), h('strong', null, `${sourceGap.entries} / ${sourceGap.limit}`)) : null,
              sourceGap.unmarked > 0 ? h('span', { className: 'loop-subject-chip is-gap' }, h('i', { 'aria-hidden': 'true' }), loopT('course.source.unmarked'), h('strong', null, String(sourceGap.unmarked))) : null) : null,
            h('div', { className: 'loop-node-heading' },
              h('div', { className: 'loop-node-heading-tabs', role: 'tablist', 'aria-label': loopT('course.page.viewTabsAria') },
                h('button', { type: 'button', role: 'tab', 'aria-selected': view === 'list' ? 'true' : 'false', className: 'loop-graph-tab' + (view === 'list' ? ' is-active' : ''), onClick: () => setView('list') }, loopT('course.page.tabList')),
                h('button', { type: 'button', role: 'tab', 'aria-selected': view === 'plan' ? 'true' : 'false', className: 'loop-graph-tab' + (view === 'plan' ? ' is-active' : ''), onClick: () => setView('plan') }, loopT('course.page.tabPlan')),
                h('button', { type: 'button', role: 'tab', 'aria-selected': view === 'graph' ? 'true' : 'false', className: 'loop-graph-tab' + (view === 'graph' ? ' is-active' : ''), onClick: () => setView('graph') }, loopT('course.page.tabGraph'))),
              h('span', null, view === 'graph' ? loopT('course.page.graphHint') : view === 'plan' ? loopT('course.page.planHint') : loopT('course.page.listHint'))),
            view === 'graph'
              ? (graphWeak === null
                ? h('div', { className: 'loop-graph-loading' }, h(Spinner, { label: loopT('course.page.graphLoading') }))
                : h(KnowledgeGraph, { key: subject.slug, subjectSlug: subject.slug, nodes, weakSkills: graphWeak, mastery: masteryMap, onOpen: openNode }))
              : view === 'plan'
                ? h(CoursePlanPanel, { subject, nodes, gap: sourceGap, onOpen: openNode, onAdjust: adjustOutline, onStart: startFromPlan, busy: planBusy })
                : h(CourseNodeList, { subject, onOpen: openNode, gap: sourceGap }),
            h('div', { className: 'loop-course-bottom' }, h('button', { type: 'button', className: 'loop-btn loop-btn-secondary', onClick: onGoToday }, loopT('course.page.bottomCta')))))),
    selection && !sheet ? h(LessonSelectionBar, { selection, busy: lessonBusy, error: lessonError, onAction: runLessonAction, onDismiss: clearSelection }) : null,
    h(LessonSummaryDialog, { open: summaryOpen, area: lessonArea, onClose: () => setSummaryOpen(false), onOpenNode: reinforce }),
    startOpen && h(StartSubjectDialog, { key: area, open: startOpen, busy: startBusy, error: startError, onClose: () => { if (!startBusy) setStartOpen(false); }, onSubmit: startSubject }),
    h(LessonOutcomeSheet, { state: sheet, onClose: () => setSheet(null), onOpenSession, onOpenNote }));
}
