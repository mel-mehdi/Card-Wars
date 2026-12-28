import { existsSync, readFileSync } from 'node:fs';
import type { GameData } from '../src/engine/types';
const file = new URL('../public/game/data.json', import.meta.url);
if (!existsSync(file)) throw new Error('public/game/data.json is missing: run "npm run import" first');
export const data = JSON.parse(readFileSync(file, 'utf8')) as GameData;
