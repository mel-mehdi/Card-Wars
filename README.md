# Card Wars for the browser

A TypeScript remake of the Windows game, with 3D pages and duels (three.js) and a flat 2D version of both. Card data and art are read from your own installed copy.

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

For the original 3D map, arenas, characters and creatures, also build `public/models/` once (293 files, about 40 MB; same Python packages and optional path):

```powershell
npm run import:models
```

Without it the 3D view still works, with standing cards on a plain table and a simple map.

**Do not publish `public/game/`, `public/models/` or `dist/`.** They contain art and text that belong to the original rights holders. Git ignores only `dist/`, so whatever is committed from the other two is as public as the repository and any site built from it.

## Host it

If `public/game/` is part of the build, the site loads it directly. If not, on first visit it asks for the files in your `public/game/` folder (`data.json` and the `.webp` images) and keeps them in that browser. Nothing is uploaded. Repeat this once in each browser you play in, and use **Settings > Replace game files** after a new import.

Progress is also saved per browser and per address, so the hosted site and localhost each have their own.

## 2D and 3D

Every page and duel opens in 3D. **Settings > 3D graphics**, or the **3D** button in a duel, switches to the flat version at any time and is remembered. On the map, drag to move, scroll, pinch or use **+** and **-** to zoom, and pick a place at the bottom to jump there. On the other pages, drag the scene to turn it a little. The 3D code and models load only when they are needed. If a device cannot show 3D, the game continues in 2D.

## Controls

Tap or drag a card to a glowing lane. Tap one of your creatures to floop it, or your hero to use their ability.
Keys: `1`-`7` select a card, `E` ends the turn, `Space` stops the battle ring, `Esc` cancels.

## Code

| Folder | Contents |
| --- | --- |
| `src/engine` | Rules, card effects and AI. No browser code, so both views share it. |
| `src/meta` | Save game, rewards, decks, chests, forge |
| `src/view` | Battle screen (2D board, text, hand and input), `board3d.ts` (3D duel), `stage3d.ts` (3D pages), `map3d.ts` (pop-up campaign map), `kit3d.ts` (shared 3D parts), card painting, layout, sound |
| `src/ui` | Menus and dialogs |
| `tools` | Importers for card data and art, and for 3D models |

`npm test` runs the rules tests, every card ability, and all 120 quest decks played to the end by the AI.

## Differences from the Windows game

- Creatures attack, floop and leave with simple movements instead of the original effects. Sounds are synthesised; the original music and voices are not included.
- The battle ring spins 3.5 times slower by default. Turn off "Relaxed battle ring" in Settings for the original speed.
- No stamina, in-app purchases, multiplayer or daily events. Each new star earns one gem.
- Two original bugs are fixed: abilities that raise floop costs now affect the opponent, and drawing a random card removes it from the deck.
