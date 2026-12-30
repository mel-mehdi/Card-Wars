# Card Wars for the browser

A TypeScript remake of the Windows game with an open world to explore, 3D pages and duels (three.js) and a flat 2D version of the pages and duels. Card data and art are read from your own installed copy.

## Run

```powershell
npm install
npm run dev
```

Open http://localhost:5178. `npm run build` writes a static site to `dist/`; `npm run preview` serves it.

If `public/game/` is missing, build it once (needs Python with `pip install UnityPy pillow`):

```powershell
npm run import
```

The importer looks for `../Card Wars/Card Wars_Data`; pass another path with `npm run import -- "path/to/Card Wars_Data"`.

For the original 3D map, arenas, characters and creatures, also build `public/models/` once (295 files, about 40 MB; same Python packages and optional path):

```powershell
npm run import:models
```

To rebuild only some of these files, add `--only` and the start of their names, for example `--only l_` for the heroes.

Without these models the 3D view still works, with standing cards on a plain table and a simple map.

**Do not publish `public/game/`, `public/models/` or `dist/`.** They contain art and text that belong to the original rights holders. Git ignores only `dist/`, so whatever is committed from the other two is as public as the repository and any site built from it.

## Host it

If `public/game/` is part of the build, the site loads it directly. If not, on first visit it asks for the files in your `public/game/` folder (`data.json` and the `.webp` images) and keeps them in that browser. Nothing is uploaded. Repeat this once in each browser you play in, and use **Settings > Replace game files** after a new import.

Progress is also saved per browser and per address, so the hosted site and localhost each have their own.

## Open world

The game opens on the **World** page: one island with all eight campaign places on it, joined by roads. You walk it as the hero of your current deck.

- **Heroes** sit at card tables. Any of the 40 can be challenged from the start, in any order; each has three duels. The board over a table shows the level of the next one. Stars count for both this page and the **Duels** page, which keeps the original order.
- **Wild creatures** roam near their homes. Stop the turning pointer in the green part three times to befriend one: you get its card and it walks with you. Another kind moves in after a day and a half.
- **Chests** (32) are hidden away from the roads and hold coins, sometimes a gem or a card. They glint when you are near.
- **Waystones** light up when you reach them. After that you can travel to them from the world map.
- The first stop has a stall for the shop and one for the forge. A place where you have beaten all heroes, opened all chests and found the waystone pays 5 gems.
- A day lasts 10 minutes. On the world map you can rest until morning, sunset or night. The red dot and the marker at the top left lead to the easiest hero left, or to the one you pick on the map.

The world is drawn like a cartoon: ink outlines, flat colours, farmland in patches, a blue meadow along a stream, mesas in the desert, leaning ice fins in the snow and a misty marsh. Evenings turn violet and coral, and an aurora hangs over the island at night. The landmarks and props are original designs.

The open world needs 3D. In 2D, use the **Duels** page.

## 2D and 3D

Every page and duel opens in 3D. **Settings > 3D graphics**, or the **3D** button in a duel, switches to the flat version at any time and is remembered. On the **Duels** map, drag to move, scroll, pinch or use **+** and **-** to zoom, and pick a place at the bottom to jump there. On the other pages, drag the scene to turn it a little. The 3D code and models load only when they are needed. If a device cannot show 3D, the game continues in 2D.

### How the 3D graphics work

- **Picture** (`render.ts`): the scene is drawn with multisampled edges, then gets ambient occlusion, a glow for bright effects and a gentle colour finish. It measures the graphics time of each frame and lowers its own quality step by step when a device needs more than 14.5 ms.
- **Light and materials** (`look.ts`): each place has its own sun, lamp or moon with real soft shadows. Creatures and heroes are shaded like cel drawings, rooms like painted wood and stone. As in the TV episode, creatures and buildings are projections: lit from inside, slightly see-through and brightest at their edges. Water, plants, hit flashes and dissolving are small additions to those materials.
- **Movement** (`motion.ts`): the original creature models only contain an idle and an entrance clip. Attacks, hits, blocks, floops, victory and defeat are made by turning the model's own bones on top of the idle clip. A creature's build (punch, swing, pounce, dive, lash, squash, stomp or cast) is read from its skeleton and card, with variants within each. Heroes use their original clips, blink, change faces and hold up their cards.
- **Effects** (`effects.ts`): one draw call for all particles, using the original effect pictures in `public/models/fx.webp`; also the dust, petals, snow or fireflies of a place.
- **Surroundings** (`scenery.ts`): instanced grass, flowers, stones and crystals planted on the floor of each room, and the corn, grass, bare trees and cotton that sprout on the landscapes when a duel starts.
- **Open world** (`world3d.ts`, `flora.ts`): the ground, sea, sky, clouds, plants and buildings are made in code, not taken from the original. The outlines are drawn over the finished picture wherever the distance to the camera bends or jumps (`ink` in `render.ts`), then smoothed. On a slow device the open world gives up effects first and keeps at least 80% of its resolution, and it returns to full quality when there is time to spare. Plants are placed square by square around the player, and people and creatures load when you come near. Heroes only have seated clips, so `Walker` in `motion.ts` stands them up and moves their bones.
- **Table** (`tabletop.ts`): played cards beside their lanes, both decks (their height follows the cards left), the opponent's hand and the ink burst where a creature fell.
- **Camera** (`board3d.ts`): strong hits and ring fights are shown from the ground with the opponent behind them. Spells light the whole room in their colour, and the winner gets turning rainbow beams.
- **Cards** (`hand3d.ts`): the hand as solid cards that are dealt, tilt towards the cursor, lean while dragged and fly to their lane.

With "reduce motion" set in the operating system, all of this movement is off.

## Online wars

The **Online** page lets two people duel each other. Create a room and send the code or link to a friend, or press **Find an opponent** to meet anyone else who is looking. Both players use their current deck and hero.

- The two browsers connect directly (WebRTC). The free public server of [PeerJS](https://peerjs.com) only introduces them, so nothing has to be installed or paid for, but matchmaking depends on that server. Some networks block direct connections; after 5 seconds the duel then runs through two free public MQTT servers (EMQX and HiveMQ), encrypted with a key only the two players have. These servers are meant for light use and come without a guarantee.
- The player who opened the room runs the rules and checks every move of the other. Hidden cards are not sent, but the host's own browser knows both hands, so this suits friendly games and not prize tournaments.
- Attacker and defender both spin the battle ring, at the relaxed speed. A turn ends after 2 minutes. Leaving counts as a loss; a lost connection does not count.
- Online duels give no coins, cards or stars.

## Controls

Open world: `W` `A` `S` `D` or the arrow keys walk, `Shift` runs, `Space` jumps, `E` uses what is in front of you, `M` opens the map. Drag or press `Q` and `R` to look around, scroll to zoom. On a touch screen, drag on the left to walk and on the right to look.

Duels: Tap or drag a card to a glowing lane. Tap one of your creatures to floop it, or your hero to use their ability.
Keys: `1`-`7` select a card, `E` ends the turn, `Space` stops the battle ring, `Esc` cancels.

## Code

| Folder | Contents |
| --- | --- |
| `src/engine` | Rules, card effects and AI. No browser code, so both views share it. |
| `src/meta` | Save game, rewards, decks, chests, forge |
| `src/world` | The island (`land.ts`: ground, roads and where everything is) and who lives there (`life.ts`). No browser code. |
| `src/net` | Online duels: finding an opponent (`link.ts`), the relay for strict networks (`relay.ts`), messages and their checks (`wire.ts`), the shared duel (`session.ts`) |
| `src/view` | Battle screen (2D board, text, hand and input), `board3d.ts` (3D duel), `stage3d.ts` (3D pages), `map3d.ts` (pop-up campaign map), `kit3d.ts` (shared 3D parts), the graphics files described above, card painting, layout, sound |
| `src/ui` | Menus and dialogs |
| `tools` | Importers for card data and art, and for 3D models |

`npm test` runs the rules tests, checks that every place on the island can be reached on foot, every card ability, all 120 quest decks played to the end by the AI, and whole online duels compared between both players.

## Differences from the Windows game

- Creatures attack, floop and leave with simple movements instead of the original effects. Sounds are synthesised; the original music and voices are not included.
- The battle ring spins 3.5 times slower by default. Turn off "Relaxed battle ring" in Settings for the original speed.
- No stamina, in-app purchases or daily events. Online duels work differently from the original's. Each new star earns one gem.
- Two original bugs are fixed: abilities that raise floop costs now affect the opponent, and drawing a random card removes it from the deck.
