import './style.css';
import { Assets } from './view/assets';
import { audio } from './view/sound';
import { BattleScreen } from './view/battle-screen';
import { Profile } from './meta/save';
import { Menus } from './ui/menus';
import { h } from './ui/dom';
import type { QuestDef } from './engine/types';

const app = document.querySelector<HTMLElement>('#app')!;

async function main(): Promise<void> {
  const fill = h('i'), note = h('p', {}, 'Shuffling the cards');
  app.replaceChildren(h('div', { class: 'splash' }, h('h1', {}, 'Card Wars'), h('div', { class: 'progress' }, fill), note));
  let art: Assets;
  try { art = await Assets.load(`${import.meta.env.BASE_URL}game/`, (n, total) => (fill.style.width = `${(n / total) * 100}%`)); }
  catch {
    note.textContent = 'The game data could not be loaded. Run "npm run import" once to build it from your installed copy, then reload this page.';
    return;
  }
  let store: Storage | null = null;
  try { store = window.localStorage; } catch { /* private mode: progress lasts until the tab closes */ }
  const profile = new Profile(art.data, store);
  audio.on = profile.save.settings.sound;

  const showMenus = (): void => { menus.render(); app.replaceChildren(menus.root); menus.focusCurrent(); };
  const fight = (q: QuestDef): void => {
    const screen = new BattleScreen(art, profile, q, (won, b) => {
      if (won === null) { screen.destroy(); showMenus(); return; }
      const rewards = profile.finish(q, won, b.stats);
      void menus.result(q, rewards).then((next) => { screen.destroy(); if (next === 'again') fight(q); else showMenus(); });
    });
    app.replaceChildren(screen.root);
    if (import.meta.env.DEV) Object.assign(window, { screen_: screen });
    void screen.start();
  };
  const menus = new Menus(art, profile, fight);
  showMenus();
}
void main();
