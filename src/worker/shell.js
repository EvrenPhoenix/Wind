import SF_WASM from "./stockfish-19-lite-single.bin";
// Wind — single-file Worker: the chat page, its icons, and the chat API.
// 2026-11-20: Wind's sky redesign: day sky and night sky themes, tabs (Chat, Wisp, Games), Wisp the mascot who chats (/api/wisp/*), chess under Games. 2026-11-12: provider usage lockouts and Wind Unified removed. Models: Breeze, Gust, Gale, Wind (NVIDIA; Instant or High). 2026-11-20: the global per-minute cap is off; each of the six AI endpoints has its own CHAT_LIMITER bucket per IP (30 a minute each) as a spam shield. 2026-11-22: home screen tidy-up (smaller W halo, softer wind streaks, smooth sky under the phone top bar). 2026-11-22: Wind 2 redesign (aurora sky, glass surfaces, card chat box with a brand edge, starter cards, gradient messages, new sidebar).
// Built by build.mjs from src/worker/shell.js, src/worker/turnstile.js and src/worker/api.js, with the page (src/page/) and its files embedded.
// If this file is all you have: PAGE_HTML below is the complete, readable page (HTML + CSS + JS) as one JSON string
// (JSON.parse it to edit, JSON.stringify to put it back). ICONS are base64 images. Everything after asset() is the API.
const PAGE_HTML = __embed("PAGE_HTML");
const PAGE_PARTS = PAGE_HTML.split("__ORIGIN__");
// App icons, social preview and install manifest (so Wind can be added to a phone's home screen).
const ICONS=__embed("ICONS"),ICON_TYPES={"/favicon.ico":"image/png","/favicon-48.png":"image/png","/apple-touch-icon.png":"image/png","/icon-192.png":"image/png","/icon-512.png":"image/png","/icon-maskable-512.png":"image/png","/og.jpg":"image/jpeg"},MANIFEST=__embed("MANIFEST"),FAVICON_SVG="<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 64 64\"><defs><linearGradient id=\"t\" x1=\"0\" y1=\"0\" x2=\"64\" y2=\"64\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#38bdf8\"/><stop offset=\".52\" stop-color=\"#3b6cf6\"/><stop offset=\"1\" stop-color=\"#7c3aed\"/></linearGradient><radialGradient id=\"h\" cx=\"18\" cy=\"8\" r=\"46\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#fff\" stop-opacity=\".34\"/><stop offset=\"1\" stop-color=\"#fff\" stop-opacity=\"0\"/></radialGradient></defs><rect width=\"64\" height=\"64\" rx=\"14.5\" fill=\"url(#t)\"/><rect width=\"64\" height=\"64\" rx=\"14.5\" fill=\"url(#h)\"/><path d=\"M8 20C12 33 15.5 44 20.5 44S27.5 33 31.5 27C35.5 33 37.5 44 42.5 44S50 31 54 19c1-3 3.5-4.5 6-3.5\" transform=\"translate(32 32.6) scale(0.72) translate(-34 -29.6)\" fill=\"none\" stroke=\"#fff\" stroke-width=\"7.2\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/></svg>",ICON_BYTES=new Map();
// Noto Sans Bengali 3.011, Bengali letters only, weights 400 to 700. Copyright 2025 The Noto Project Authors
// (https://github.com/notofonts/bengali). Licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org).
// Wind serves it itself (at FONT_PATH) so Bengali looks the same on every device and works offline. A browser only
// fetches it when the page shows Bengali text (see the @font-face rule in styles.css).
const FONT_PATH = "/fonts/noto-sans-bengali-3011.woff2";
const FONT_B64 = __embed("FONT_B64");
let FONT_BYTES = null;
function fontResponse(base) {
  if (!FONT_BYTES) { const s = atob(FONT_B64); FONT_BYTES = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) FONT_BYTES[i] = s.charCodeAt(i); }
  return new Response(FONT_BYTES, { headers: { ...base, "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable" } });
}
// Chess pieces for Wind's chess game, in the style of chess.com's "Neo" set (their own artwork is not used).
// Kings, queens, rooks, knights and pawns: the "Tatiana" set; bishops: the "Staunty" set, recoloured to
// Tatiana's fill, ink and line weight so the set reads as one. Both sets are by sadsnake1 (as used by Lichess:
// https://github.com/lichess-org/lila/tree/master/public/piece) and licensed under Creative Commons
// Attribution-NonCommercial-ShareAlike 4.0 (https://creativecommons.org/licenses/by-nc-sa/4.0/). This adapted set is
// shared under the same licence. Non-commercial use only: if Wind is ever sold or carries ads, swap these out.
// Served at /chess/v2/<piece>.svg (wK, bQ, ...), fetched only when someone opens chess. /chess/v1/ (the old Celtic set's path) now serves
// these too, so a page cached before the switch still shows pieces.
const CHESS_PIECES = __embed("CHESS_PIECES");
function chessPiece(p, base) {
  const m = /^\/chess\/v[12]\/([wb][KQRBNP])\.svg$/.exec(p); if (!m || !CHESS_PIECES[m[1]]) return null;
  return new Response(CHESS_PIECES[m[1]], { headers: { ...base, "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "public, max-age=31536000, immutable" } });
}
const SF_JS = __embed("SF_JS");
const SF_COPYING = __embed("SF_COPYING");
// Stockfish 19 (lite, single-threaded) for the chess page: the engine script (SF_JS), its WebAssembly (SF_WASM, a binary
// data module) and its licence (SF_COPYING), served at /chess/engine/19.0.1/. GPLv3; source: the v19.0.1 tag of
// https://github.com/nmrugg/stockfish.js (see src/engine/README.md). The engine runs in the visitor's browser.
const SF_DIR = "/chess/engine/19.0.1/";
function chessEngine(p, base) {
  if (!p.startsWith(SF_DIR)) return null;
  const f = p.slice(SF_DIR.length), long = "public, max-age=31536000, immutable";
  // the engine's own worker policy: its script and WebAssembly from here, nothing else
  if (f === "stockfish-19-lite-single.js") return new Response("/* Stockfish.js 19.0.1, GPLv3. Source: https://github.com/nmrugg/stockfish.js/tree/v19.0.1 · licence: " + SF_DIR + "Copying.txt */\n" + SF_JS, { headers: { ...base, "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": long, "Content-Security-Policy": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'" } });
  if (f === "stockfish-19-lite-single.wasm") return new Response(SF_WASM, { headers: { ...base, "Content-Type": "application/wasm", "Cache-Control": long } });
  if (f === "Copying.txt") return new Response(SF_COPYING, { headers: { ...base, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" } });
  return null;
}
// Service worker: the app (and the chats saved in this browser) still opens when the phone is offline. The page always
// comes from the network when it can; the saved copy is only a fallback, and /api/ is never touched.
const SW_JS=`const SHELL="wind-shell-v1";
self.addEventListener("install",()=>self.skipWaiting());
self.addEventListener("activate",e=>e.waitUntil((async()=>{for(const k of await caches.keys())if(k!==SHELL)await caches.delete(k);await self.clients.claim()})()));
self.addEventListener("fetch",e=>{const r=e.request;if(r.method!=="GET")return;const u=new URL(r.url);if(u.origin!==location.origin||u.pathname.startsWith("/api/"))return;
 if(r.mode==="navigate"&&u.pathname==="/"){e.respondWith(fetch(r).then(res=>{if(res.ok){const c=res.clone();e.waitUntil(caches.open(SHELL).then(s=>s.put("/",c)))}return res}).catch(async()=>(await caches.match("/"))||Response.error()));return}
 if(/^\\/(favicon|apple-touch-icon|icon-|manifest|fonts\\/)/.test(u.pathname))e.respondWith(caches.open(SHELL).then(async s=>{const hit=await s.match(r);if(hit)return hit;const res=await fetch(r);if(res.ok)e.waitUntil(s.put(r,res.clone()));return res}))});
`;
const WISP_SHADE_JS=__embed("WISP_SHADE_JS");
// A page address that doesn't exist gets a small HTML page with a link home, with the page's security headers (the
// API keeps its JSON answers). It has no script, so the page CSP holds as it is.
const NOT_FOUND_HTML='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="dark light"><title>Not found · Wind</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;padding:24px;font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;background:#07080d;color:#e9edf5}main{max-width:28rem;text-align:center}h1{font-size:1.6rem;margin:0 0 .5rem}p{color:#a7b0c0;margin:0 0 1.5rem}a{display:inline-block;padding:.7rem 1.3rem;border-radius:999px;background:linear-gradient(135deg,#38bdf8,#3b6cf6 52%,#7c3aed);color:#fff;font-weight:600;text-decoration:none}@media (prefers-color-scheme:light){body{background:#eef4fb;color:#0b1220}p{color:#4a5568}}</style></head><body><main><h1>Page not found</h1><p>There is nothing at this address. Wind lives on its home page.</p><a href="/">Go to Wind</a></main></body></html>';
function asset(p,origin){return assetFile(p,origin)||(p.startsWith("/api/")?null:new Response(NOT_FOUND_HTML,{status:404,headers:PAGE_HEADERS}))}
// robots.txt and sitemap.xml name the site by the address it was asked on (the page does the same with __ORIGIN__).
function assetFile(p,origin){const base={"X-Content-Type-Options":"nosniff"};if(p==="/wisp-shade.js")return new Response(WISP_SHADE_JS,{headers:{...base,"Content-Type":"text/javascript; charset=utf-8","Cache-Control":"public, max-age=3600"}});if(p===FONT_PATH)return fontResponse(base);if(p.startsWith("/chess/engine/"))return chessEngine(p,base);if(p.startsWith("/chess/"))return chessPiece(p,base);if(p==="/robots.txt")return new Response("User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: "+origin+"/sitemap.xml\n",{headers:{...base,"Content-Type":"text/plain; charset=utf-8","Cache-Control":"public, max-age=86400"}});if(p==="/sitemap.xml")return new Response("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">\n  <url><loc>"+origin+"/</loc></url>\n</urlset>\n",{headers:{...base,"Content-Type":"application/xml; charset=utf-8","Cache-Control":"public, max-age=86400"}});if(p==="/sw.js")return new Response(SW_JS,{headers:{...base,"Content-Type":"text/javascript; charset=utf-8","Cache-Control":"no-cache"}});if(p==="/manifest.webmanifest")return new Response(MANIFEST,{headers:{...base,"Content-Type":"application/manifest+json; charset=utf-8","Cache-Control":"public, max-age=3600"}});if(p==="/favicon.svg")return new Response(FAVICON_SVG,{headers:{...base,"Content-Type":"image/svg+xml; charset=utf-8","Cache-Control":"public, max-age=86400"}});const b=ICONS[p];if(!b)return null;let bytes=ICON_BYTES.get(p);if(!bytes){const s=atob(b);bytes=new Uint8Array(s.length);for(let i=0;i<s.length;i++)bytes[i]=s.charCodeAt(i);ICON_BYTES.set(p,bytes)}return new Response(bytes,{headers:{...base,"Content-Type":ICON_TYPES[p]||"image/png","Cache-Control":"public, max-age=86400"}})}
