// 浮层挂在 body，需从所属编辑器取得颜色，不能让看板与侧栏互相覆盖主题。
export function syncNoteOverlayTheme(element, view) {
  if (!element.hidden || !view.dom?.isConnected) return;
  const style = view.dom.ownerDocument.defaultView.getComputedStyle(view.dom);
  for (const key of ['--loop-surface', '--loop-raised', '--loop-ink', '--loop-muted', '--loop-accent',
    '--loop-accent-soft', '--loop-body', '--loop-mono', '--dsw-radius-md', '--dsw-radius-sm', '--dsw-alias-border-l3']) {
    element.style.setProperty(key, style.getPropertyValue(key));
  }
}
