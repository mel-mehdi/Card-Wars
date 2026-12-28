# Card Wars for the browser

A TypeScript remake of the Windows game, with a 3D table (three.js) and a flat 2D board. Card data and art are read from your own installed copy.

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

For the original 3D arenas, opponents and creatures, also build `public/models/` once (286 files, about 40 MB; same Python packages and optional path):

```powershell
npm run import:models
```

Without it the 3D view still works, with standing cards on a plain table.

**Do not publish `public/game/`, `public/models/` or `dist/`.** They contain art and text that belong to the original rights holders. Git ignores `public/models/` and `dist/`.

## Host it

A site built from this repository contains no game art. On first visit it asks for the files in your `public/game/` folder (`data.json` and the `.webp` images) and keeps them in that browser. Nothing is uploaded. Repeat this once in each browser you play in, and use **Settings > Replace game files** after a new import.

Progress is also saved per browser and per address, so the hosted site and localhost each have their own.

## 2D and 3D

Duels open in 3D. The **3D** button in a duel, or **Settings > 3D board**, switches to the flat board at any time and is remembered. The 3D code and models load only when they are needed. If a device cannot show 3D, the duel continues in 2D.

## Controls

Tap or drag a card to a glowing lane. Tap one of your creatures to floop it, or your hero to use their ability.
Keys: `1`-`7` select a card, `E` ends the turn, `Space` stops the battle ring, `Esc` cancels.

## Code

| Folder | Contents |
| --- | --- |
| `src/engine` | Rules, card effects and AI. No browser code, so both views share it. |
| `src/meta` | Save game, rewards, decks, chests, forge |
| `src/view` | Battle screen (2D board, text, hand and input), `board3d.ts` (the 3D table), card painting, layout, sound |
| `src/ui` | Menus and dialogs |
| `tools` | Importers for card data and art, and for 3D models |

`npm test` runs the rules tests, every card ability, and all 120 quest decks played to the end by the AI.

## Differences from the Windows game

- Creatures attack, floop and leave with simple movements instead of the original effects. Sounds are synthesised; the original music and voices are not included.
- The battle ring spins 3.5 times slower by default. Turn off "Relaxed battle ring" in Settings for the original speed.
- No stamina, in-app purchases, multiplayer or daily events. Each new star earns one gem.
- Two original bugs are fixed: abilities that raise floop costs now affect the opponent, and drawing a random card removes it from the deck.
