import { defineConfig } from 'vite';
// Relative base so the build can be hosted from any sub-folder.
export default defineConfig({ base: './', build: { target: 'es2022' }, server: { port: 5178, strictPort: true } });
