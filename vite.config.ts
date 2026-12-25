import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react(), {
    name: 'normalize-html-line-endings',
    transformIndexHtml: { order: 'pre', handler: html => html.replace(/\r\n/g, '\n') },
  }, {
    name: 'preload-initial-screen',
    apply: 'build',
    transformIndexHtml: { order: 'post', handler(html, context) {
      const bundle=context.bundle;
      if (!bundle || !context.filename.endsWith('index.html')) return html;
      // 只预取首屏及其静态依赖。分包由构建结果决定，避免手填哈希或抢下全部次级页面。
      const routes=['Login','Workbench','OfflineDesk'].map(name=>{
        const entry=Object.values(bundle).find(file=>file.type==='chunk' && file.name===name);
        if(!entry) throw new Error(`Missing page ${name}`);
        const assets=new Set<string>();
        function collect(key:string) {
          const file=bundle![key];
          if (!file || file.type!=='chunk' || file.isEntry || assets.has(key))return;
          assets.add(key);
          for (const css of file.viteMetadata?.importedCss ?? [])assets.add(css);
          for (const dep of file.imports)collect(dep);
        }
        collect(entry.fileName);
        return Array.from(assets);
      });
      const hint=`<script id="initial-screen">(()=>{let i=0;if(!navigator.onLine)i=2;else try{if(localStorage.getItem('tongshi.session'))i=1}catch{}for(const p of ${JSON.stringify(routes)}[i]){const l=document.createElement('link');if(p.endsWith('.css')){l.rel='preload';l.as='style'}else l.rel='modulepreload';l.crossOrigin='';l.href='./'+p;document.head.appendChild(l)}})()</script>`;
      return html.replace('<script type="module"',hint+'\n    <script type="module"');
    }},
  }],
  build: {
    rollupOptions: {
      output:{chunkFileNames: chunk => chunk.facadeModuleId?.includes('apple-liquid-glass-webgl')
        ? 'assets/glassFx-[hash].js' : 'assets/[name]-[hash].js'},
      input: {
        main: 'index.html',
        showcase: 'showcase.html',
      },
    },
  },
  server: {
    port: 5180,
    open: true,
    // Agent 服务在 8787，前端只管调 /api
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
});
