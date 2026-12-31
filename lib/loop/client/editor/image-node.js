/**
 * 笔记图片节点：Markdown 仍是唯一真相，节点只负责 `![alt](src "title")` 的往返。
 *
 * src 只接受两种形态：
 *   · `deepstudy-asset:<id>` —— 指向笔记库里 `type:'image'` 的资源（真正的 data URL 存在资源里），
 *     这是落盘的唯一形态，短、可定点往返、不把几 MB 的 base64 写进 .md；
 *   · `data:image/(png|jpeg|webp);base64,…` —— 仅编辑期显示。受控引用只在渲染时
 *     转成 data URL，文档节点始终保存原 ID，避免相同图片的不同资源相互覆盖。
 * 其余 http(s) / 相对路径一律拒绝：笔记不加载远端图片（离线、无 Referer 泄漏）。
 */

import { Node, mergeAttributes } from '@tiptap/core';

/** 笔记库内图片资源的引用前缀。 */
export const NOTE_ASSET_SCHEME = 'deepstudy-asset:';

const ASSET_ID_RE = /^[a-z0-9-]{1,96}$/;
const ASSET_SRC_RE = /^deepstudy-asset:([a-z0-9-]{1,96})$/;
const DATA_SRC_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]*={0,2}$/i;

/** `deepstudy-asset:<id>` → id；不是受控引用时返回空串。 */
export function noteAssetId(src) {
  if (typeof src !== 'string') return '';
  const m = ASSET_SRC_RE.exec(src.trim());
  return m ? m[1] : '';
}

/** 资源 id 合法（小写 ASCII，1..96）。 */
export function isNoteAssetId(id) {
  return typeof id === 'string' && ASSET_ID_RE.test(id);
}

/** 受控引用或编辑期 data URL；其余（含外链、相对路径、javascript:）一律 null。 */
export function normalizeNoteImageSrc(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value || value.length > 8 * 1024 * 1024) return null;
  if (ASSET_SRC_RE.test(value)) return value;
  if (DATA_SRC_RE.test(value)) return value;
  return null;
}

/** Markdown 图片语法里的 alt：转义会破坏语法的字符，保往返定点。 */
function serializeAlt(alt) {
  const text = String(alt == null ? '' : alt).replace(/\r?\n/g, ' ').trim();
  return text.replace(/([\\[\]])/g, '\\$1');
}

function serializeTitle(title) {
  const text = String(title == null ? '' : title).replace(/\r?\n/g, ' ').trim();
  return text ? ' "' + text.replace(/([\\"])/g, '\\$1') + '"' : '';
}

export const NoteImage = Node.create({
  name: 'image',
  inline: true,
  group: 'inline',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: element => {
          const id = element.getAttribute('data-note-asset');
          const src = normalizeNoteImageSrc(element.getAttribute('src'));
          return isNoteAssetId(id) && src && this.options.resolveAsset?.(id) === src ? NOTE_ASSET_SCHEME + id : src;
        },
        renderHTML: attributes => (attributes.src ? { src: attributes.src } : {}),
      },
      alt: { default: null },
      title: { default: null },
    };
  },

  parseHTML() {
    return [{ tag: 'img[src]' }];
  },

  renderHTML({ HTMLAttributes }) {
    const id = noteAssetId(HTMLAttributes.src);
    const display = id ? this.options.resolveAsset?.(id) : HTMLAttributes.src;
    return ['img', mergeAttributes(HTMLAttributes, {
      src: normalizeNoteImageSrc(display),
      'data-note-asset': id || null,
      class: 'loop-note-image',
      loading: 'lazy',
      decoding: 'async',
      referrerpolicy: 'no-referrer',
      draggable: 'true',
    })];
  },

  parseMarkdown(token) {
    const src = normalizeNoteImageSrc(token && token.href);
    // 非法 src（外链/相对路径）不建节点：交给 inspect 判不稳、界面回退原文，
    // 这里返回 null 让管理器走文本兜底，绝不吞掉用户原文。
    if (!src) return null;
    const alt = token && token.text != null ? String(token.text) : '';
    const title = token && token.title != null ? String(token.title) : '';
    return {
      type: 'image',
      attrs: { src, alt: alt || null, title: title || null },
    };
  },

  renderMarkdown(node) {
    const attrs = node && node.attrs ? node.attrs : {};
    const src = normalizeNoteImageSrc(attrs.src);
    if (!src) return '';
    return `![${serializeAlt(attrs.alt)}](${src}${serializeTitle(attrs.title)})`;
  },

  addCommands() {
    return {
      /** 插入图片节点；src 必须是受控引用或 data URL，否则 false。 */
      setNoteImage: attrs => ({ commands }) => {
        const src = normalizeNoteImageSrc(attrs && attrs.src);
        if (!src) return false;
        return commands.insertContent({
          type: this.name,
          attrs: { src, alt: attrs && attrs.alt ? String(attrs.alt) : null, title: attrs && attrs.title ? String(attrs.title) : null },
        });
      },
    };
  },
});

export default NoteImage;
