type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> & { class?: string; onclick?: (e: MouseEvent) => void };
/** Tiny element builder. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false || v === null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el && k !== 'style' && k !== 'role') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k === 'class' ? 'class' : k, v === true ? '' : String(v));
  }
  el.append(...children.filter((c): c is Node | string => !!c || c === ''));
  return el;
}
/** Modal dialog. Resolves with the value passed to `close`; Escape gives null when allowed. */
export function dialog<T>(title: string, build: (close: (v: T) => void) => Child[], dismissable = true): Promise<T | null> {
  return new Promise((resolve) => {
    let result: T | null = null;
    const box = h('dialog', { class: 'sheet', 'aria-label': title });
    const close = (v: T) => { result = v; box.close(); };
    box.append(h('h2', {}, title), ...build(close).filter((c): c is Node | string => !!c));
    box.addEventListener('cancel', (e) => { if (!dismissable) e.preventDefault(); });
    box.addEventListener('click', (e) => { if (dismissable && e.target === box) box.close(); });
    box.addEventListener('close', () => { box.remove(); resolve(result); });
    document.body.append(box);
    box.showModal();
  });
}
let toastTimer = 0;
export function toast(text: string): void {
  let el = document.querySelector<HTMLElement>('.toast');
  if (!el) { el = h('div', { class: 'toast', role: 'status' }); document.body.append(el); }
  el.textContent = text; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), Math.max(2200, text.length * 45));
}
