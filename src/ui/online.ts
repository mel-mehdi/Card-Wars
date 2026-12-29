import type { Profile } from '../meta/save';
import type { Found, LinkError, Trouble } from '../net/link';
import type { Goodbye, OnlineDuel, Session } from '../net/session';
import { cleanName } from '../net/wire';
import type { Assets } from '../view/assets';
import { sfx } from '../view/sound';
import { dialog, h, toast } from './dom';

type State = { is: 'idle' } | { is: 'busy'; text: string } | { is: 'hosting'; code: string } | { is: 'searching' } | { is: 'rematch' };
const TROUBLE: Record<Trouble, string> = {
  none: 'Nobody is waiting under that code. Check it with your friend; the room only exists while their page is open.',
  full: 'That duel has already started without you.', taken: 'That room code is in use. Try again.',
  blocked: 'You found each other, but no connection could be made, directly or through the relay. Try another Wi-Fi or mobile data.',
  asleep: 'The other player’s page does not answer. Ask them to open it again and keep it on screen, then try once more.',
  offline: 'The matchmaking server cannot be reached. Check your internet connection and try again.', cancelled: '',
};

/** The Online page: finding an opponent, and what happens before and after a duel with them. */
export class OnlinePage {
  /** Starts the duel screen. The result closes it again. */
  onDuel: (d: OnlineDuel) => () => void = () => () => {};
  /** Called when the page has something new to show. */
  redraw: () => void = () => {};
  invite = '';
  private state: State = { is: 'idle' };
  private note = '';
  private search: AbortController | null = null;
  private session: Session | null = null;
  private closeDuel: (() => void) | null = null;
  constructor(private art: Assets, private profile: Profile) {}

  /** The hero to seat opposite ours, once there is one. */
  get rival(): string | null { return this.state.is === 'rematch' ? this.session?.foe?.leader ?? null : null; }
  /** Stops waiting and says goodbye, for when the player goes elsewhere. */
  stop(): boolean {
    const was = this.state.is !== 'idle';
    this.search?.abort(); this.search = null;
    this.session?.leave(); this.session = null;
    this.state = { is: 'idle' }; this.note = '';
    return was;
  }
  private set(state: State, note = ''): void { this.state = state; this.note = note; this.redraw(); }
  private get name(): string { return cleanName(this.profile.save.online.name); }
  private get setup() { const { leader, lands, cards } = this.profile.deck; return { leader, lands, cards, level: this.profile.level(leader) }; }

  private async find(how: 'room' | 'join' | 'quick', code = ''): Promise<void> {
    this.stop(); sfx('tap');
    const search = (this.search = new AbortController());
    this.set({ is: 'busy', text: how === 'join' ? `Joining room ${code}` : 'Connecting' });
    try {
      const { newCode, openRoom, joinRoom, quickMatch } = await import('../net/link'), { Session } = await import('../net/session');
      const waiting = (state: State) => () => { if (this.search === search) this.set(state); }, mine = newCode();
      const found: Found = how === 'room' ? await openRoom(mine, search.signal, waiting({ is: 'hosting', code: mine })) : how === 'join' ? await joinRoom(code, search.signal) : await quickMatch(search.signal, waiting({ is: 'searching' }));
      if (this.search !== search) { found.link.close(); return; }
      this.search = null;
      const session = (this.session = new Session(found, this.profile.data));
      session.onDuel = (d) => { this.state = { is: 'idle' }; this.note = ''; sfx('win'); this.closeDuel = this.onDuel(d); };
      session.onChange = () => { if (this.state.is === 'rematch') this.redraw(); };
      session.onGone = (why) => this.gone(session, why);
      this.set({ is: 'busy', text: 'Opponent found' });
      session.ready(this.name, this.setup);
    } catch (e) {
      if (this.search !== search) return;
      this.search = null;
      console.warn('No online duel', e);
      this.set({ is: 'idle' }, TROUBLE[(e as LinkError).kind] ?? 'The online duel could not start. Try again.');
    }
  }
  /** The opponent is no longer there. During a duel that ends it. */
  private gone(session: Session, why: Goodbye): void {
    if (this.session !== session) return;
    const name = session.foe?.name ?? 'Your opponent', close = this.closeDuel;
    const text = why === 'left' ? `${name} left.` : why === 'lost' ? `The connection to ${name} was lost.` : `${name} may be using a different version of the game, so the duel was stopped.`;
    this.session = null;
    if (!close) { this.set({ is: 'idle' }, text); return; }
    this.closeDuel = null;
    this.state = { is: 'idle' };
    if (why === 'left') this.count(true);
    close();
    if (why === 'left') sfx('win');
    void dialog(why === 'left' ? 'You win!' : 'Duel over', (done) => [h('p', {}, why === 'left' ? `${name} gave up.` : `${text} It does not count as a win or a loss.`), h('div', { class: 'row' }, h('button', { class: 'btn green', onclick: () => done(true) }, 'Continue'))]);
  }
  private count(won: boolean): void { this.profile.save.online[won ? 'won' : 'lost']++; this.profile.persist(); }
  /** Our player gave up. */
  gaveUp(): void { this.count(false); this.closeDuel = null; this.stop(); }
  /** Shows the result over the finished duel. The caller closes the duel afterwards. */
  async finished(won: boolean): Promise<void> {
    this.closeDuel = null;
    this.count(won);
    const session = this.session, name = session?.foe?.name ?? 'Your opponent', { online } = this.profile.save;
    const again = await dialog<boolean>(won ? 'You win!' : 'You lose', (close) => [
      this.art.spriteEl(won ? 'WinBanner_Text' : 'LoseBanner_Straight', 300, 70),
      h('p', {}, won ? `You beat ${name}.` : `${name} won this one.`),
      h('p', { class: 'meta' }, `Online record: ${online.won} won, ${online.lost} lost.`),
      h('div', { class: 'row' }, h('button', { class: 'btn green', onclick: () => close(true) }, 'Play again'), h('button', { class: 'btn grey', onclick: () => close(false) }, 'Leave')),
    ]);
    if (this.session !== session || !session) return; // they left meanwhile; the page says so
    if (again) this.state = { is: 'rematch' }; else this.stop();
  }
  /** Once the page is back on screen, asks for the rematch that was chosen. */
  resume(): void { if (this.state.is === 'rematch') this.session?.ready(this.name, this.setup); }

  // ---- page ----
  render(): Node[] {
    const p = this.profile, s = this.state, { online } = p.save, d = p.deck, problem = p.deckProblem(), hero = p.leaderById.get(d.leader)!;
    const head = [h('h1', { class: 'title' }, 'Online wars'), this.note ? h('p', { class: 'note', role: 'alert' }, this.note) : null];
    const cancel = h('button', { class: 'btn grey', onclick: () => { this.stop(); this.redraw(); } }, 'Cancel');
    const wait = (title: string, ...more: (Node | null)[]) => [...head, h('section', { class: 'box waiting', role: 'status' }, h('h2', {}, title), h('div', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')), ...more, h('div', { class: 'row' }, cancel))].filter((x) => x !== null);
    if (s.is === 'busy') return wait(s.text);
    if (s.is === 'searching') return wait('Looking for an opponent', h('p', {}, 'The duel starts as soon as someone else presses Quick match. Keep this page open.'));
    if (s.is === 'rematch') return wait(`Waiting for ${this.session?.foe?.name ?? 'your opponent'}`, h('p', {}, 'The next duel starts when you have both chosen to play again.'));
    if (s.is === 'hosting') {
      const link = `${location.origin}${location.pathname}?room=${s.code}`;
      const copy = async (text: string, done: string) => { try { await navigator.clipboard.writeText(text); toast(done); } catch { toast('Copying is blocked here. Select the code and copy it.'); } };
      return wait('Waiting for your friend', h('p', {}, 'Send them this code or the link. The duel starts when they join. Keep this page open and on screen: a phone may pause it while you use another app.'), h('output', { class: 'code' }, s.code),
        h('div', { class: 'row' }, h('button', { class: 'btn green', onclick: () => void copy(link, 'Link copied') }, 'Copy link'), h('button', { class: 'btn', onclick: () => void copy(s.code, 'Code copied') }, 'Copy code')));
    }
    const field = h('input', { type: 'text', class: 'text code-in', value: this.invite, maxLength: 200, autocomplete: 'off', spellcheck: false, placeholder: 'ABCDE', 'aria-label': 'Room code' });
    const join = async (e: Event) => { e.preventDefault(); const { readCode } = await import('../net/link'), code = readCode(field.value); if (code.length !== 5) { toast('A room code has 5 letters or digits.'); field.focus(); return; } this.invite = ''; void this.find('join', code); };
    const named = h('input', { type: 'text', class: 'text', value: online.name, maxLength: 16, autocomplete: 'nickname', placeholder: 'Player', onchange: () => { online.name = named.value.trim() ? cleanName(named.value) : ''; p.persist(); } });
    return [...head,
      h('label', { class: 'field' }, h('span', {}, 'Your name, shown to your opponent'), named),
      h('p', {}, `You play with ${d.name}: ${hero.name}, level ${p.level(d.leader)}. `, h('span', { class: 'meta' }, `Online record: ${online.won} won, ${online.lost} lost.`)),
      problem ? h('p', { class: 'note' }, `${problem} Change it on the Deck page.`) : null,
      this.invite ? h('p', { class: 'note ok' }, `You are invited to room ${this.invite}. Press Join to start.`) : null,
      h('section', { class: 'box' }, h('h2', {}, 'Play with a friend'),
        h('form', { class: 'join', onsubmit: join }, field, h('button', { class: 'btn green', type: 'submit', disabled: !!problem }, 'Join')),
        h('div', { class: 'row' }, h('button', { class: 'btn', disabled: !!problem, onclick: () => void this.find('room') }, 'Create a room'))),
      h('section', { class: 'box' }, h('h2', {}, 'Quick match'), h('p', {}, 'Duel anyone who is looking for an opponent right now.'),
        h('div', { class: 'row' }, h('button', { class: 'btn gold', disabled: !!problem, onclick: () => void this.find('quick') }, 'Find an opponent'))),
      h('p', { class: 'meta' }, 'Online, attacker and defender both spin the battle ring, and a turn lasts at most 2 minutes. The two browsers connect directly, so your opponent’s device can see your IP address. If a network does not allow that, the duel runs encrypted through a public relay.'),
    ].filter((x) => x !== null);
  }
}
