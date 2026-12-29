import './style.css';
import { Assets } from './view/assets';
import { audio } from './view/sound';
import { BattleScreen } from './view/battle-screen';
import { Profile } from './meta/save';
import { Menus } from './ui/menus';
import { forgetFiles, readSelection, storedFiles, storeFiles, type FileSet } from './view/game-files';
import { h } from './ui/dom';
import type { GameData, QuestDef } from './engine/types';

const app = document.querySelector<HTMLElement>('#app')!;

/** Asks for the player's own game files and waits until a complete set is chosen. */
function askForFiles(problem = ''): Promise<FileSet> {
  return new Promise((resolve) => {
    const note = h('p', { class: 'note', role: 'alert', hidden: !problem }, problem);
    const take = async (list: Iterable<File>) => {
      try { resolve(await readSelection(list)); }
      catch (e) { note.textContent = (e as Error).message; note.hidden = false; }
    };
    const input = h('input', { type: 'file', multiple: true, accept: '.json,.webp', class: 'sr', id: 'files', onchange: () => { void take([...input.files!]); input.value = ''; } });
    const box = h('div', { class: 'files', ondragover: (e: Event) => e.preventDefault(), ondrop: (e: DragEvent) => { e.preventDefault(); void take([...(e.dataTransfer?.files ?? [])]); } },
      h('h2', {}, 'Add your game files'),
      h('p', {}, 'This site does not include the card art. Select all the files in the public/game folder of your project, or drop them here.'),
      input, h('label', { class: 'btn green', for: 'files' }, 'Choose files'), note,
      h('p', { class: 'meta' }, 'They stay in this browser and are not uploaded. You only need to do this once per browser. No files yet? The project README explains how to create them from your copy of the game.'));
    app.replaceChildren(h('div', { class: 'splash' }, h('h1', {}, 'Card Wars'), box));
  });
}

async function loadAssets(): Promise<Assets> {
  const show = (): ((n: number, total: number) => void) => {
    const fill = h('i');
    app.replaceChildren(h('div', { class: 'splash' }, h('h1', {}, 'Card Wars'), h('div', { class: 'progress' }, fill), h('p', {}, 'Shuffling the cards'), h('p', { class: 'credit' }, 'Created by el_mehdi_m')));
    return (n, total) => { fill.style.width = `${(n / total) * 100}%`; };
  };
  const base = `${import.meta.env.BASE_URL}game/`;
  show();
  const data = await Assets.published(base);
  if (data) return Assets.load(data, base, show());
  let files = await storedFiles().catch(() => undefined), problem = '';
  for (;;) {
    const chosen = files ?? (await askForFiles(problem));
    try {
      const art = await Assets.load(JSON.parse(await chosen.get('data.json')!.text()) as GameData, chosen, show());
      // Without storage (private windows, full disk) the game still runs until the tab closes.
      if (!files) await storeFiles(chosen).catch(() => undefined);
      return art;
    } catch (e) { problem = `${(e as Error).message} Choose the files again.`; files = undefined; }
  }
}

async function main(): Promise<void> {
  let art: Assets;
  try { art = await loadAssets(); }
  catch (e) {
    app.replaceChildren(h('div', { class: 'splash' }, h('h1', {}, 'Card Wars'), h('p', {}, `The game could not load. ${(e as Error).message}`), h('button', { class: 'btn green', onclick: () => location.reload() }, 'Try again')));
    return;
  }
  let store: Storage | null = null;
  try { store = window.localStorage; } catch { /* private mode: progress lasts until the tab closes */ }
  const profile = new Profile(art.data, store);
  audio.on = profile.save.settings.sound;

  const showMenus = (): void => { menus.render(); app.replaceChildren(menus.root); menus.focusCurrent(); };
  const fight = (q: QuestDef): void => {
    menus.sleep();
    const screen = new BattleScreen(art, profile, q, (won, b) => {
      if (won === null) { screen.destroy(); showMenus(); return; }
      const rewards = profile.finish(q, won, b.stats);
      void menus.result(q, rewards).then((next) => { screen.destroy(); if (next === 'again') fight(q); else showMenus(); });
    });
    app.replaceChildren(screen.root);
    if (import.meta.env.DEV) Object.assign(window, { screen_: screen });
    void screen.start();
  };
  const menus = new Menus(art, profile, fight, () => void forgetFiles().finally(() => location.reload()));
  menus.war.onDuel = (duel) => {
    for (const d of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) d.close();
    menus.sleep();
    const close = (): void => { screen.destroy(); showMenus(); };
    const screen = new BattleScreen(art, profile, duel.quest, (won) => {
      if (won === null) { menus.war.gaveUp(); close(); return; }
      void menus.war.finished(won).then(() => { close(); menus.war.resume(); });
    }, duel);
    app.replaceChildren(screen.root);
    if (import.meta.env.DEV) Object.assign(window, { screen_: screen });
    void screen.start();
    return () => { for (const d of document.querySelectorAll<HTMLDialogElement>('dialog[open]')) d.close(); close(); };
  };
  // An invitation link opens the Online page with the code filled in.
  const room = /^[A-Z0-9]{5}$/.exec(new URLSearchParams(location.search).get('room')?.toUpperCase() ?? '')?.[0];
  if (room) { menus.war.invite = room; history.replaceState(null, '', location.pathname); menus.render('online'); }
  showMenus();
}
void main();
