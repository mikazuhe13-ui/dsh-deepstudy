// 只发送用户确认的关键词。站外元数据按纯文本显示，不执行署名中的 HTML。
function picturePriority(title) {
  if (/diagram|schematic|section|cutaway|exploded|示意|剖面|结构/i.test(title)) return 2;
  if (/advertisement|patent|stamp|postcard|catalogue|广告|邮票/i.test(title)) return 0;
  return 1;
}

function commonsImages(payload) {
  if (payload.error) throw new Error(payload.error.code);
  const seen = new Set();
  const results = [];
  const pages = [...(payload.query?.pages || [])];
  pages.sort((a, b) => picturePriority(b.title) - picturePriority(a.title) || a.index - b.index);
  for (const page of pages) {
    const info = page.imageinfo?.[0];
    if (picturePriority(page.title) === 0 && results.length >= 2) continue;
    if (!info || !/^image\/(jpeg|png|webp|gif|svg\+xml)$/.test(info.mime)) continue;
    if (![info.url, info.thumburl].every(url => /^https:\/\/upload\.wikimedia\.org\//.test(url))) continue;
    if (seen.has(info.sha1 || info.url)) continue;
    seen.add(info.sha1 || info.url);
    const meta = info.extmetadata || {};
    const author = String(meta.Artist?.value || '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    results.push({
      title: page.title.replace(/^File:/, '').replace(/\.[^.]+$/, ''),
      source: 'https://commons.wikimedia.org/?curid=' + page.pageid,
      original: info.url, preview: info.thumburl,
      credit: [decodeInlineEntities(author), meta.LicenseShortName?.value].filter(Boolean).join(' · '),
      // 只用体积可控的原图重试，防止一次下载多张超大工程图。
      backup: info.size <= 4000000 && info.url !== info.thumburl ? info.url : '',
    });
    if (results.length === 6) break;
  }
  return results;
}

async function fetchPictures(query, signal) {
  const params = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', origin: '*',
    generator: 'search', gsrnamespace: '6', gsrlimit: '12',
    gsrsearch: query + ' filetype:bitmap|drawing',
    prop: 'imageinfo', iiprop: 'url|size|mime|sha1|extmetadata', iiurlwidth: '960',
    iiextmetadatafilter: 'Artist|LicenseShortName',
  });
  async function get(url) {
    const response = await fetch(url, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }
  const providers = await Promise.allSettled([
    get('https://commons.wikimedia.org/w/api.php?' + params).then(commonsImages),
    get('https://api.openverse.org/v1/images/?page_size=10&q=' + encodeURIComponent(query)).then(body =>
      body.results.filter(row => !row.mature && /^https:\/\/api\.openverse\.org\/v1\/images\/[\da-f-]+\/thumb\/$/.test(row.thumbnail)
        && /^https:\/\//.test(row.url) && /^https:\/\//.test(row.foreign_landing_url))
        .map(row => ({
          provider: 'Openverse', title: (row.title || query).replace(/^File:/i, '').replace(/\.(gif|jpe?g|webp|svg|png)$/i, ''), preview: row.thumbnail,
          source: row.foreign_landing_url, original: row.url,
          credit: [row.creator, row.license?.toUpperCase(), row.license_version].filter(Boolean).join(' · '),
        }))),
  ]);
  const keywords = query.toLowerCase().split(/\s+/);
  const rank = image => {
    const title = image.title.toLowerCase().replace(/[\s_-]+/g, ' ');
    return picturePriority(title) + (title === query.toLowerCase() ? 2 : 0) + keywords.filter(word => title.includes(word)).length * 2;
  };
  const seen = new Set();
  const images = providers.flatMap(result => result.value || []).sort((a, b) => rank(b) - rank(a) || Number(Boolean(a.provider)) - Number(Boolean(b.provider)))
    .filter(image => {
      const name = image.title.toLowerCase().replace(/[\s_-]+/g, '');
      if (seen.has(name) || seen.has(image.original)) return false;
      seen.add(name);
      seen.add(image.original);
      return true;
    }).slice(0, 6);
  if (!images.length && providers.some(result => result.status === 'rejected')) throw new Error('Unavailable');
  return images;
}

// 每个关键词保存一份完整快照，元数据和图片一起更新，避免只剩失效外链。
async function cachePictures(query, items, signal) {
  const cache = await caches.open('deepstudy.pictures.v1');
  const key = '/deepstudy/picture-cache?q=' + encodeURIComponent(query);
  if (!items) {
    const entry = await cache.match(key);
    return entry ? entry.json() : [];
  }
  const saved = [];
  for (const item of items) {
    if (signal.aborted) return;
    try {
      const response = await fetch(item.preview, { signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!response.ok) continue;
      const blob = await response.blob();
      if (!/^image\/(png|jpeg|gif|webp)$/.test(blob.type) || blob.size > 1400000) continue;
      const preview = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
      saved.push({ ...item, preview, backup: '' });
      if (saved.length === 3) break;
    } catch { /* 个别图片禁止跨域读取，继续尝试下一张。 */ }
  }
  if (!saved.length || signal.aborted) return;
  await cache.put(key, new Response(JSON.stringify(saved)));
  const keys = await cache.keys();
  for (const old of keys.slice(0, -12)) await cache.delete(old);
}

function LessonImageSearch({ title, focus, auto, onAuto, onAsk }) {
  const [query, setQuery] = useState(title.slice(0, 100));
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState('');
  const current = useRef(null);
  const lastQuery = useRef('');
  const autoSearch = auto && Boolean(focus);
  useEffect(() => {
    if (autoSearch) search(query, true);
    else setStatus(previous => previous === 'loading' ? '' : previous);
    return () => {
      current.current?.abort();
      current.current = null;
    };
  }, [autoSearch, title, focus]);

  async function search(term, preferCache) {
    const words = term.trim();
    if (!words) return;
    current.current?.abort();
    const request = new AbortController();
    current.current = request;
    setStatus('loading');
    if (words !== lastQuery.current) setItems([]);
    const cached = await cachePictures(words).catch(() => []);
    if (current.current !== request) return;
    if (cached.length) {
      lastQuery.current = words;
      setItems(cached);
      if (preferCache || !navigator.onLine) { setStatus('cached'); return; }
    }
    try {
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12000)]);
      const images = await fetchPictures(words, signal);
      if (current.current !== request) return;
      if (!images.length && cached.length) { setStatus('cached'); return; }
      lastQuery.current = words;
      setItems(images);
      setStatus(images.length ? '' : 'empty');
      if (images.length) cachePictures(words, images, AbortSignal.any([request.signal, AbortSignal.timeout(25000)])).catch(() => {});
    } catch {
      if (current.current === request) setStatus(cached.length ? 'cached' : 'error');
    }
  }
  return h('details', { className: 'loop-pictures', open: focus ? true : undefined },
    h('summary', null, focus || loopT('pictures.title')),
    onAuto ? h('label', { className: 'loop-auto-picture' },
      h('input', { type: 'checkbox', checked: auto, onChange: event => onAuto(event.target.checked) }),
      loopT('pictures.auto')) : null,
    h('form', { onSubmit: event => { event.preventDefault(); search(query, false); } },
      h('input', { value: query, maxLength: 100, 'aria-label': loopT('pictures.query'),
        onChange: event => setQuery(event.target.value) }),
      h('button', { className: 'loop-btn loop-btn-primary', disabled: !query.trim() || status === 'loading' },
        loopT(status === 'error' ? 'pictures.retry' : 'pictures.search'))),
    h('small', { role: 'status' }, status ? loopT('pictures.' + status) : 'Wikimedia Commons · Openverse'),
    h('div', { className: 'loop-picture-grid' }, items.map(item =>
      h(LessonPicture, { key: item.original + (status === 'cached' ? '-offline' : ''), item, onAsk, focus },
        h('img', { src: item.preview, alt: item.title, loading: 'lazy', referrerPolicy: 'no-referrer' })))));
}

function PictureViewer({ src, alt, close, original, onAsk, focus }) {
  const noteKey = original && 'deepstudy.mark.v1:' + original;
  const [mark, setMark] = useState(() => {
    try { return noteKey && JSON.parse(localStorage.getItem(noteKey)); } catch { return null; }
  });
  const [marking, setMarking] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  function updateMark(next) {
    setMark(next);
    if (!noteKey) return;
    try {
      if (next) localStorage.setItem(noteKey, JSON.stringify(next));
      else localStorage.removeItem(noteKey);
      setUnsaved(false);
    } catch { setUnsaved(true); }
  }
  function placeMark(event) {
    if (!marking) return;
    const image = event.currentTarget.querySelector('img');
    const rect = image.getBoundingClientRect();
    const fit = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
    const x = 0.5 + (event.clientX - rect.left - rect.width / 2) / (image.naturalWidth * fit);
    const y = 0.5 + (event.clientY - rect.top - rect.height / 2) / (image.naturalHeight * fit);
    if (!(x >= 0 && y >= 0 && x <= 1 && y <= 1)) return;
    updateMark({ x, y, text: mark?.text || '' });
    setMarking(false);
  }
  const [ratio, setRatio] = useState(null);
  const stage = useRef(null);
  function measure() {
    const frame = stage.current;
    const image = frame?.querySelector('img');
    if (!image?.naturalWidth) return;
    const fit = Math.min(frame.clientWidth / image.naturalWidth, frame.clientHeight / image.naturalHeight);
    setRatio({ width: fit * image.naturalWidth, height: fit * image.naturalHeight });
  }
  useEffect(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);
  const dialog = useRef(null);
  const drag = useRef(null);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  function zoom(delta) {
    setScale(value => Math.max(1, Math.min(6, value + delta)));
  }
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    function wheel(event) {
      event.preventDefault();
      zoom(event.deltaY < 0 ? 0.25 : -0.25);
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => {
      element.removeEventListener('wheel', wheel);
      element.close();
    };
  }, []);
  useEffect(() => { if (scale === 1) setOffset({ x: 0, y: 0 }); }, [scale]);
  function move(event) {
    if (!drag.current || scale === 1) return;
    const frame = event.currentTarget;
    const limitX = frame.clientWidth * (scale - 1) / 2;
    const limitY = frame.clientHeight * (scale - 1) / 2;
    setOffset({
      x: Math.max(-limitX, Math.min(limitX, event.clientX - drag.current.x)),
      y: Math.max(-limitY, Math.min(limitY, event.clientY - drag.current.y)),
    });
  }
  function control(label, action, text) {
    return h('button', { type: 'button', className: 'loop-btn loop-btn-sm',
      onClick: action, 'aria-label': loopT('pictures.' + label) }, text);
  }
  return h('dialog', { className: 'loop-picture-viewer', ref: dialog, 'aria-label': alt,
    onCancel: close, onClick: event => { if (event.target === dialog.current) close(); } },
    h('span', { className: 'loop-picture-tools' },
      control('minus', () => zoom(-0.5), '−'),
      control('reset', () => setScale(1), Math.round(scale * 100) + '%'),
      control('plus', () => zoom(0.5), '+'),
      original && ratio ? control('mark', () => setMarking(!marking), loopT('pictures.mark')) : null,
      control('close', close, '×')),
    h('span', { className: 'loop-picture-stage', ref: stage, onClick: placeMark, onDoubleClick: () => setScale(1),
      onPointerDown: event => {
        if (marking) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX - offset.x, y: event.clientY - offset.y };
      },
      onPointerMove: move, onLostPointerCapture: () => { drag.current = null; },
    }, h('img', { src, alt, onLoad: measure, draggable: false, referrerPolicy: 'no-referrer', onError: close,
      style: { transform: 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + scale + ')' } }),
      mark && ratio ? h('span', { className: 'loop-mark-dot', style: {
        left: 'calc(50% + ' + (offset.x + (mark.x - 0.5) * ratio.width * scale) + 'px)',
        top: 'calc(50% + ' + (offset.y + (mark.y - 0.5) * ratio.height * scale) + 'px)',
      } }) : null),
    !ratio ? h('span', { role: 'status' }, loopT('pictures.wait')) : null,
    marking ? h('span', null, loopT('pictures.pick')) : null,
    mark ? h('span', { className: 'loop-picture-tools' },
      h('input', { value: mark.text, maxLength: 300, placeholder: loopT('pictures.explain'),
        'aria-label': loopT('pictures.explain'), onChange: event => updateMark({ ...mark, text: event.target.value }) }),
      onAsk ? control('ask', () => {
        close();
        onAsk([loopT('pictures.question'), focus, alt, original,
          'x=' + Math.round(mark.x * 100) + '%, y=' + Math.round(mark.y * 100) + '%', mark.text].filter(Boolean).join('\n'));
      }, loopT('pictures.ask')) : null,
      control('remove', () => updateMark(null), loopT('pictures.remove'))) : null,
    unsaved ? h('span', { role: 'status' }, loopT('pictures.unsaved')) : null,
    h('span', { className: 'loop-picture-label' }, alt));
}

// 对心曲柄滑块：从左止点量起，连杆水平投影取正根。长度均以 mm 计。
function SliderCrank({ initial }) {
  const [angle, setAngle] = useState(initial);
  const [part, setPart] = useState('crank');
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!running) return;
    let frame;
    const start = performance.now();
    function tick(time) {
      setAngle(Math.round(angle + (time - start) * 0.06) % 360);
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [running]);
  const radians = angle * Math.PI / 180;
  const x = 40 * Math.cos(radians);
  const y = 40 * Math.sin(radians);
  const position = x + Math.sqrt(120 ** 2 - y ** 2);
  const pivot = 96;
  const pinX = pivot + x * 2;
  const pinY = 108 - y * 2;
  const slideX = pivot + position * 2;
  const color = id => part === id ? 'var(--loop-accent)' : 'var(--loop-muted)';
  const parts = ['crank', 'rod', 'slider'];
  return h('section', { className: 'loop-crank' },
    h('strong', null, loopT('pictures.mechanism')),
    h('svg', { viewBox: '0 0 468 210', role: 'img', 'aria-label': loopT('pictures.mechanism') },
      h('circle', { cx: pivot, cy: 108, r: 80, fill: 'none', stroke: 'var(--loop-control)', strokeDasharray: '5 5' }),
      h('path', { d: 'M 12 108 H 458 M 212 82 H 458 M 212 134 H 458', stroke: 'var(--loop-control)', strokeWidth: 2 }),
      h('rect', { x: slideX - 30, y: 85, width: 60, height: 46, rx: 6, fill: color('slider'), onClick: () => setPart('slider') }),
      h('line', { x1: pivot, y1: 108, x2: pinX, y2: pinY, stroke: color('crank'), strokeWidth: 19, strokeLinecap: 'round', onClick: () => setPart('crank') }),
      h('line', { x1: pinX, y1: pinY, x2: slideX, y2: 108, stroke: color('rod'), strokeWidth: 12, strokeLinecap: 'round', onClick: () => setPart('rod') }),
      [[pivot,108],[pinX,pinY],[slideX,108]].map(([cx,cy], index) =>
        h('circle', { key: index, cx, cy, r: 5, fill: 'var(--loop-ground)', pointerEvents: 'none' }))),
    h('div', null, parts.map(id => h('button', { type: 'button', key: id, className: 'loop-btn loop-btn-sm',
      'aria-pressed': part === id, onClick: () => setPart(id) }, loopT('pictures.' + id)))),
    h('p', null, loopT('pictures.' + part + 'Info')),
    h('div', null,
      h('button', { type: 'button', className: 'loop-btn loop-btn-sm', onClick: () => setRunning(!running) },
        loopT(running ? 'pictures.pause' : 'pictures.play')),
      h('input', { type: 'range', min: 0, max: 360, value: angle, 'aria-label': loopT('pictures.angle'),
        onChange: event => { setRunning(false); setAngle(Number(event.target.value)); } }),
      h('output', null, angle + '° · ' + loopT('pictures.travel') + ' ' + (position - 80).toFixed(1) + ' mm')));
}
