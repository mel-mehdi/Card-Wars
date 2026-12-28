# Card Wars for the browser

A TypeScript remake of the Windows game, drawn in 2D on a canvas. Card data and art are read from your own installed copy.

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

**Do not publish `public/game/` or `dist/`.** Both contain art and text that belong to the original rights holders. Git ignores both.

## Host it

A site built from this repository contains no game art. On first visit it asks for the files in your `public/game/` folder (`data.json` and the `.webp` images) and keeps them in that browser. Nothing is uploaded. Repeat this once in each browser you play in, and use **Settings > Replace game files** after a new import.

Progress is also saved per browser and per address, so the hosted site and localhost each have their own.

## Controls

Tap or drag a card to a glowing lane. Tap one of your creatures to floop it, or your hero to use their ability.
Keys: `1`-`7` select a card, `E` ends the turn, `Space` stops the battle ring, `Esc` cancels.

## Code

| Folder | Contents |
| --- | --- |
| `src/engine` | Rules, card effects and AI. No browser code, so another renderer (3D, for example) can use it as is. |
| `src/meta` | Save game, rewards, decks, chests, forge |
| `src/view` | Canvas battle screen, card painting, layout, sound |
| `src/ui` | Menus and dialogs |
| `tools` | Importer |

`npm test` runs the rules tests, every card ability, and all 120 quest decks played to the end by the AI.

## Differences from the Windows game

- 2D board instead of 3D arenas and character animations. Sounds are synthesised; the original music and voices are not included.
- The battle ring spins 3.5 times slower by default. Turn off "Relaxed battle ring" in Settings for the original speed.
- No stamina, in-app purchases, multiplayer or daily events. Each new star earns one gem.
- Two original bugs are fixed: abilities that raise floop costs now affect the opponent, and drawing a random card removes it from the deck.
