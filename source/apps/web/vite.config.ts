import { defineConfig, searchForWorkspaceRoot } from 'vite';

// Served from https://agcbim.github.io/bim5d-viewer/ (GitHub Pages of AGCBIM/bim5d-viewer)
// Development only: B5D_LOCAL_DIR lets `vite` serve a local copy of the web data (open the page with ?local),
// so the viewer can be tested without a token. The build never contains it.
export default defineConfig(({ command }) => {
  const local = command === 'serve' ? (process.env.B5D_LOCAL_DIR ?? '').split('\\').join('/') : '';
  return {
    base: './',
    build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1500, sourcemap: false },
    server: { port: 5199, fs: { allow: [searchForWorkspaceRoot(process.cwd()), ...(local ? [local] : [])] } },
    define: { __B5D_LOCAL_DIR__: JSON.stringify(local) },
  };
});
