import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import * as Terser from 'terser';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function build() {
  const rootDir = path.resolve(__dirname, '..');
  const dagPath = path.join(rootDir, 'shared', 'household_dag.js');
  const srcPath = path.join(rootDir, 'bookmarklet', 'bookmarklet.js');

  // Sync shared/household_dag.js into Clone App, Extension, and Bookmarklet before minifying
  if (fs.existsSync(dagPath)) {
    const dagCode = fs.readFileSync(dagPath, 'utf8').trim();
    const cloneDagPath = path.join(rootDir, 'public', 'online-application-family-card', 'household_dag.js');
    const extDagPath = path.join(rootDir, 'extension', 'household_dag.js');
    if (fs.existsSync(path.dirname(cloneDagPath))) fs.copyFileSync(dagPath, cloneDagPath);
    if (fs.existsSync(path.dirname(extDagPath))) fs.copyFileSync(dagPath, extDagPath);
    let bmRaw = fs.readFileSync(srcPath, 'utf8');
    const startMark = '// >>> FC_HOUSEHOLD_DAG_START';
    const endMark = '// <<< FC_HOUSEHOLD_DAG_END';
    const si = bmRaw.indexOf(startMark);
    const ei = bmRaw.indexOf(endMark);
    if (si !== -1 && ei !== -1 && ei > si) {
      const indentedDag = dagCode.split('\n').map((l) => (l ? '  ' + l : '')).join('\n');
      const nextBm = bmRaw.slice(0, si + startMark.length) + '\n' + indentedDag + '\n  ' + bmRaw.slice(ei);
      if (nextBm !== bmRaw) {
        fs.writeFileSync(srcPath, nextBm, 'utf8');
        console.log('[Build] Embedded shared/household_dag.js into bookmarklet/bookmarklet.js');
      }
    }
  }
  const distMinPath = path.join(rootDir, 'bookmarklet', 'bookmarklet.min.js');
  const publicMinPath = path.join(rootDir, 'public', 'bookmarklet', 'bookmarklet.min.js');
  const publicAppMinPath = path.join(rootDir, 'public', 'bookmarklet', 'app.min.js');
  const publicLoaderPath = path.join(rootDir, 'public', 'bookmarklet', 'loader.min.js');
  const publicUserScriptPath = path.join(rootDir, 'public', 'bookmarklet', 'familycard.user.js');
  const publicSrcPath = path.join(rootDir, 'public', 'bookmarklet', 'bookmarklet.js');

  console.log('[Build] Reading bookmarklet source from:', srcPath);
  const srcCode = fs.readFileSync(srcPath, 'utf8');

  console.log('[Build] Minifying with Terser...');
  const minResult = await Terser.minify(srcCode, {
    compress: {
      drop_console: false,
    },
    mangle: true
  });

  if (minResult.error) {
    throw minResult.error;
  }

  // 1. Pure minified JS (compact UTF-8 for remote <script src> and mobile loader)
  const rawMinCode = minResult.code;

  // 2. Full inline bookmarklet (ascii_only pass prevents %E0%A6%... UTF-8 URI inflation on desktop drag & drop)
  const asciiUriMin = await Terser.minify(rawMinCode, {
    compress: false,
    mangle: false,
    format: { ascii_only: true, comments: false }
  });
  const bookmarkletCode = 'javascript:' + encodeURI((asciiUriMin && asciiUriMin.code) || rawMinCode).replace(/#/g, '%23');

  // 3. Tiny 1-line Mobile Chrome Loader Bookmarklet (Hardened: in-flight lock + visual toast + Cache API / localStorage fallback)
  const mobileLoaderCode = "javascript:!function(){if(window.__fcOpenModal)return void window.__fcOpenModal();if(window.__fcBmL)return;window.__fcBmL=1;var k='fc_app_v19',u='https://familycard-10n.pages.dev/bookmarklet/app.min.js',c=null,d=document,b=d.body||d.documentElement,ld=d.createElement('div');try{c=localStorage.getItem(k)}catch(e){}ld.textContent='⏳ Family Card সহকারী লোড হচ্ছে...';ld.style.cssText='position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#0f172a;color:#fff;padding:8px 14px;border-radius:999px;font:700 12px/1.3 sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.35)';if(b)try{b.appendChild(ld)}catch(e){}var cl=function(){window.__fcBmL=0;try{if(ld&&ld.parentNode)ld.parentNode.removeChild(ld)}catch(e){}},f=function(url,ms){var ac=typeof AbortController!=='undefined'?new AbortController():null,tm=ac?setTimeout(function(){ac.abort()},ms):0;return fetch(url+'?t='+Date.now(),ac?{signal:ac.signal,cache:'no-store'}:{cache:'no-store'}).then(function(r){clearTimeout(tm);if(!r.ok)throw 0;return r.text()}).then(function(t){if(!t||t.length<=999||/^\\s*</.test(t))throw 0;return t}).catch(function(e){clearTimeout(tm);throw e})},sv=function(t){try{if(window.caches)caches.open('fc_bm_v19').then(function(ch){ch.put(u,new Response(t,{headers:{'Content-Type':'application/javascript'}}))}).catch(function(){})}catch(e){}try{localStorage.removeItem('fc_app_v18');localStorage.removeItem('fc_app_v15');localStorage.setItem(k,t)}catch(e){}};f(u,6000).catch(function(){return f(u,4500)}).then(function(t){cl();sv(t);(0,eval)(t)}).catch(function(){if(c&&c.length>999&&!/^\\s*</.test(c)){cl();try{(0,eval)(c);return}catch(e){}}var rn=function(){cl();var s=d.createElement('script');s.src=u+'?t='+Date.now();(d.head||b).appendChild(s)};try{if(window.caches){caches.open('fc_bm_v19').then(function(ch){return ch.match(u)}).then(function(r){return r?r.text():Promise.reject(0)}).then(function(t){cl();(0,eval)(t)}).catch(rn)}else rn()}catch(e){rn()}})}();";

  // 4. Tampermonkey / Violentmonkey Userscript for automatic execution on mobile & desktop
  const userScriptHeader = `// ==UserScript==
// @name         Family Card AI Assistant (NID & BRC Scanner + Auto-Fill + Room Chat)
// @namespace    https://familycard-10n.pages.dev/
// @version      2.0.0
// @description  Automated NID/BRC OCR (Gemini + DeepSeek), Step 2 Personal Info Processor, Section 3-9 Smart Defaults & Cross-Device Room Messaging for fc.bhata.gov.bd
// @author       Rajbari City App
// @match        https://fc.bhata.gov.bd/*
// @match        http://fc.bhata.gov.bd/*
// @updateURL    https://familycard-10n.pages.dev/bookmarklet/familycard.user.js
// @downloadURL  https://familycard-10n.pages.dev/bookmarklet/familycard.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

`;
  const userScriptCode = userScriptHeader + rawMinCode;

  const distAppMinPath = path.join(rootDir, 'bookmarklet', 'app.min.js');
  const distLoaderPath = path.join(rootDir, 'bookmarklet', 'loader.min.js');
  const distUserScriptPath = path.join(rootDir, 'bookmarklet', 'familycard.user.js');
  const srcIndexPath = path.join(rootDir, 'bookmarklet', 'index.html');
  const publicIndexPath = path.join(rootDir, 'public', 'bookmarklet', 'index.html');
  const srcStylePath = path.join(rootDir, 'bookmarklet', 'style.css');
  const publicStylePath = path.join(rootDir, 'public', 'bookmarklet', 'style.css');

  fs.mkdirSync(path.dirname(publicMinPath), { recursive: true });
  fs.writeFileSync(distMinPath, bookmarkletCode, 'utf8');
  fs.writeFileSync(distAppMinPath, rawMinCode, 'utf8');
  fs.writeFileSync(distLoaderPath, mobileLoaderCode, 'utf8');
  fs.writeFileSync(distUserScriptPath, userScriptCode, 'utf8');
  console.log(`[Build] Written ${distMinPath} (${bookmarkletCode.length} chars)`);

  fs.writeFileSync(publicMinPath, bookmarkletCode, 'utf8');
  console.log(`[Build] Written ${publicMinPath} (${bookmarkletCode.length} chars)`);

  fs.writeFileSync(publicAppMinPath, rawMinCode, 'utf8');
  console.log(`[Build] Written ${publicAppMinPath} (${rawMinCode.length} chars - pure minified JS)`);

  fs.writeFileSync(publicLoaderPath, mobileLoaderCode, 'utf8');
  console.log(`[Build] Written ${publicLoaderPath} (${mobileLoaderCode.length} chars - 1-line mobile loader)`);

  fs.writeFileSync(publicUserScriptPath, userScriptCode, 'utf8');
  console.log(`[Build] Written ${publicUserScriptPath} (${userScriptCode.length} chars - Userscript)`);

  fs.writeFileSync(publicSrcPath, srcCode, 'utf8');
  console.log(`[Build] Written ${publicSrcPath} (${srcCode.length} chars)`);

  if (fs.existsSync(srcStylePath)) {
    fs.copyFileSync(srcStylePath, publicStylePath);
    console.log(`[Build] Synced ${publicStylePath}`);
  }
  if (fs.existsSync(srcIndexPath)) {
    fs.copyFileSync(srcIndexPath, publicIndexPath);
    console.log(`[Build] Synced ${publicIndexPath}`);
  }

  console.log('✅ Bookmarklet build completed successfully!');
}

build().catch((err) => {
  console.error('❌ Build failed:', err);
  process.exit(1);
});
