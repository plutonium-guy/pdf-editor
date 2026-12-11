/// <reference lib="webworker" />
/** Offline support. The precache list and version are written in by scripts/sw-manifest.mjs. */
import { activate, CACHE_PREFIX, install, respond } from './sw/core';

declare const self: ServiceWorkerGlobalScope;

const DATA = '__SW_DATA__';
const { version, files } = DATA.startsWith('{') ? (JSON.parse(DATA) as { version: string; files: string[] }) : { version: 'dev', files: [] };
const CACHE = `${CACHE_PREFIX}${version}`;
const BASE = new URL('./', self.location.href).href;

self.addEventListener('install', (e) => {
  e.waitUntil(install(caches, CACHE, files, BASE, (r) => fetch(r)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(activate(caches, CACHE).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(BASE)) return;
  e.respondWith(respond(req, caches, CACHE, BASE, (r) => fetch(r)).then((r) => r ?? fetch(req)));
});
