import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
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
      const indentedDag = dagCode.replace(/\r\n/g, '\n').split('\n').map((l) => (l ? '  ' + l : '')).join('\n');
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
  const appSha256 = crypto.createHash('sha256').update(rawMinCode, 'utf8').digest('hex');
  const manifestJson = JSON.stringify({
    version: '2.0.0',
    sha256: appSha256,
    bytes: Buffer.byteLength(rawMinCode, 'utf8'),
    builtAt: new Date().toISOString()
  }, null, 2);

  // 2. Full inline bookmarklet (ascii_only pass prevents %E0%A6%... UTF-8 URI inflation on desktop drag & drop)
  const asciiUriMin = await Terser.minify(rawMinCode, {
    compress: false,
    mangle: false,
    format: { ascii_only: true, comments: false }
  });
  const bookmarkletCode = 'javascript:' + encodeURI((asciiUriMin && asciiUriMin.code) || rawMinCode).replace(/#/g, '%23');

  // 3. Hardened 1-line Mobile Chrome Loader Bookmarklet (Domain allowlist + SHA-256 integrity verification + in-flight lock + Cache API / localStorage fallback)
  const mobileLoaderCode = "javascript:!function(){var h=String(location.hostname||'').toLowerCase(),okH=/^(?:fc\\.bhata\\.gov\\.bd|familycard-10n\\.pages\\.dev|[a-z0-9-]+\\.familycard-10n\\.pages\\.dev|localhost|127\\.0\\.0\\.1)$/.test(h),okP=location.protocol==='https:'||/^(?:localhost|127\\.0\\.0\\.1)$/.test(h);if(!okH||!okP)return void alert('🔒 Family Card সহকারী শুধু HTTPS fc.bhata.gov.bd পোর্টালে কাজ করে!');if(window.__fcOpenModal)return void window.__fcOpenModal();if(window.__fcBmL)return;window.__fcBmL=1;var k='fc_app_v19',kh='fc_app_v19_sha',u='https://familycard-10n.pages.dev/bookmarklet/app.min.js',mu='https://familycard-10n.pages.dev/bookmarklet/manifest.json',c=null,chash='',d=document,b=d.body||d.documentElement,ld=d.createElement('div');try{c=localStorage.getItem(k)}catch(e){}try{chash=localStorage.getItem(kh)||''}catch(e){}ld.textContent='⏳ Family Card সহকারী যাচাই ও লোড হচ্ছে...';ld.style.cssText='position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#0f172a;color:#fff;padding:8px 14px;border-radius:999px;font:700 12px/1.3 sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.35)';if(b)try{b.appendChild(ld)}catch(e){}var cl=function(){window.__fcBmL=0;try{if(ld&&ld.parentNode)ld.parentNode.removeChild(ld)}catch(e){}},vh=function(t,exp){if(!exp||!window.crypto||!crypto.subtle||typeof TextEncoder==='undefined')return Promise.resolve(false);return crypto.subtle.digest('SHA-256',new TextEncoder().encode(t)).then(function(buf){var got=Array.from(new Uint8Array(buf),function(x){return x.toString(16).padStart(2,'0')}).join('');return got===String(exp).toLowerCase()}).catch(function(){return false})},ft=function(url,ms){var ac=typeof AbortController!=='undefined'?new AbortController():null,tm=ac?setTimeout(function(){ac.abort()},ms):0;return fetch(url+'?t='+Date.now(),ac?{signal:ac.signal,cache:'no-store'}:{cache:'no-store'}).then(function(r){clearTimeout(tm);if(!r.ok)throw 0;return r.text()}).catch(function(e){clearTimeout(tm);throw e})},f=function(ms){return Promise.all([ft(u,ms),ft(mu,ms).then(function(s){return JSON.parse(s)})]).then(function(res){var t=res[0],m=res[1];if(!t||t.length<=999||/^\\s*</.test(t))throw 0;var exp=m&&m.sha256?m.sha256:'';if(!exp)throw new Error('missing_sha');return vh(t,exp).then(function(ok){if(!ok)throw new Error('integrity_mismatch');return{t:t,sha:exp}})})},sv=function(t,sha){if(!sha)return;try{if(window.caches)caches.open('fc_bm_v19').then(function(ch){ch.put(u,new Response(t,{headers:{'Content-Type':'application/javascript'}}))}).catch(function(){})}catch(e){}try{localStorage.removeItem('fc_app_v18');localStorage.removeItem('fc_app_v15');localStorage.setItem(k,t);localStorage.setItem(kh,sha)}catch(e){}};f(6000).catch(function(){return f(4500)}).then(function(o){cl();sv(o.t,o.sha);(0,eval)(o.t)}).catch(function(){var runCached=function(code){if(!code||code.length<=999||/^\\s*</.test(code))return Promise.reject(0);if(!chash)return Promise.reject(0);return vh(code,chash).then(function(ok){if(!ok)throw 0;cl();(0,eval)(code)})};runCached(c).catch(function(){var rn=function(){cl();alert('⚠️ সার্ভার থেকে নিরাপদ লোড ব্যর্থ হয়েছে — আবার চেষ্টা করুন।')};try{if(window.caches&&chash){caches.open('fc_bm_v19').then(function(ch){return ch.match(u)}).then(function(r){return r?r.text():Promise.reject(0)}).then(runCached).catch(rn)}else rn()}catch(e){rn()}})})}();";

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
  const distManifestPath = path.join(rootDir, 'bookmarklet', 'manifest.json');
  const publicManifestPath = path.join(rootDir, 'public', 'bookmarklet', 'manifest.json');
  const distUserScriptPath = path.join(rootDir, 'bookmarklet', 'familycard.user.js');
  const srcIndexPath = path.join(rootDir, 'bookmarklet', 'index.html');
  const publicIndexPath = path.join(rootDir, 'public', 'bookmarklet', 'index.html');
  const srcStylePath = path.join(rootDir, 'bookmarklet', 'style.css');
  const publicStylePath = path.join(rootDir, 'public', 'bookmarklet', 'style.css');

  fs.mkdirSync(path.dirname(publicMinPath), { recursive: true });
  fs.writeFileSync(distMinPath, bookmarkletCode, 'utf8');
  fs.writeFileSync(distAppMinPath, rawMinCode, 'utf8');
  fs.writeFileSync(distLoaderPath, mobileLoaderCode, 'utf8');
  fs.writeFileSync(distManifestPath, manifestJson, 'utf8');
  fs.writeFileSync(distUserScriptPath, userScriptCode, 'utf8');
  console.log(`[Build] Written ${distMinPath} (${bookmarkletCode.length} chars)`);

  fs.writeFileSync(publicMinPath, bookmarkletCode, 'utf8');
  console.log(`[Build] Written ${publicMinPath} (${bookmarkletCode.length} chars)`);
  const publicRootMinPath = path.join(rootDir, 'public', 'bookmarklet.min.js');
  fs.writeFileSync(publicRootMinPath, bookmarkletCode, 'utf8');
  console.log(`[Build] Written ${publicRootMinPath} (static zero-Worker root copy)`);

  fs.writeFileSync(publicAppMinPath, rawMinCode, 'utf8');
  console.log(`[Build] Written ${publicAppMinPath} (${rawMinCode.length} chars - pure minified JS)`);

  fs.writeFileSync(publicLoaderPath, mobileLoaderCode, 'utf8');
  console.log(`[Build] Written ${publicLoaderPath} (${mobileLoaderCode.length} chars - 1-line mobile loader)`);

  fs.writeFileSync(publicManifestPath, manifestJson, 'utf8');
  console.log(`[Build] Written ${publicManifestPath} (sha256: ${appSha256.slice(0, 16)}...)`);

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
