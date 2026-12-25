const release = {"version":"0.3.0-route.3","files":{"index.html":"37109c9d36165e4d526a24e582314f861e9e9f1c4ae30e7891357c2abd3a4303","style.css":"d5780fa3fee4a304e40a77ceb1b8f7a9cc94db8316055f14822d39ba0026e808","package-config.js":"5f219c185df99796ea9b70e86f64440282fc38771a94ddb8c7977247a362de28","single-case.js":"ca2fe4e4a2ea68ca368b3777d19cf622a9019dbbfa2a77ac3e1d5853d25502a5","app.js":"69514c2a0c45cdb9311f022052fffcafcf9e4b85be1e834f0287fd0d73988780","manual-batch.js":"6600af02c1265875f803af1d104191041745d609babe598898f5e329fc7693ff","warehouse-route.js":"e8865cbae145aa00e778a609bc287163ee9cceaf7cf016545811a56a6d74dabe","warehouse-navigation.json":"82090a17cf44dbdc504716e53d0f4a1f4d854c58ee5e1440ccaffb27c4a33422","route-session.js":"ea735399fa8f755177535cf7e8e0e6751656062de8b0ea816b05b20c9a1c0175","navigation.html":"34d0a680de9242462903f773181b1142c2dfa0334156e3b7a4e1a8b567adca14","navigation-lab.js":"196eab18df31c04be99fa0448788324774f8be189fbce1cfb4e4955ce386b852","plan.jpg":"208ceddc2641a947950cb0a1acd8b710371e60b4695b735c4b21954051dece09","nopriz.png":"b928873419a25e892ee2d72e693c152053e9b92b705e82d311a8d0cabfbcfc30","demo-shelf.jpg":"a88daa528ad10e6c6ded33bcb9057f92dcbd693ddc6035e7c0d2c858467ac3ef"},"privateCatalog":false,"workingOnly":true,"workerHash":"9358a9a5ed9142ba62cf8e836a9723820d3a84dc6e2f17582586277de9385c71","id":"e60962e1e57d4a88198e6f3ebe41268ba6f95b062e8f8b7aa1e0fd865753fc38"};
const warehousePackage = {
  // The worker reports the validated release actually used by this page.
  cacheName: null,
  cacheKey(id) {
    return 'warehouse-single-case-shell-' + id;
  },
  // Pixel coordinates in app.js are approved for this specific 1930 × 1320 map.
  mapHash: '208ceddc2641a947950cb0a1acd8b710371e60b4695b735c4b21954051dece09',
  manualSyncEndpoint: null,
  resources: ['index.html', 'style.css', 'package-config.js', 'single-case.js', 'app.js', 'manual-batch.js','warehouse-route.js','warehouse-navigation.json','route-session.js','navigation.html','navigation-lab.js',
    'plan.jpg', 'nopriz.png', 'demo-shelf.jpg'],
  validCatalog(catalog) {
    return catalog?.schema === 2 && !catalog.demo && this.validFolderCatalog(catalog);
  },
  validFolderCatalog(catalog) {
    const {folders, count, searchableCount, revision, shelfEnds, unverifiedRanges = []} = catalog;
    if (!Array.isArray(folders) || folders.length === 0 || folders.length !== count
      || typeof revision !== 'string' || !revision) return false;
    const ids = new Set();
    const places = new Set();
    const exact = new Set();
    const ranges = [];
    if (shelfEnds !== undefined) {
      if (!shelfEnds || typeof shelfEnds !== 'object' || Array.isArray(shelfEnds)) return false;
      for (const [key, end] of Object.entries(shelfEnds)) {
        if (!/^С-\d{2}(?:-[АБ])?-\d+-\d+$/.test(key) || !Number.isSafeInteger(end) || end < 1) return false;
      }
    }
    const validNumber = number => Number.isInteger(number) && number >= 6 && number <= 210300;
    if (!Array.isArray(unverifiedRanges) || !unverifiedRanges.every((range, i) =>
      Array.isArray(range) && range.length === 2 && range.every(validNumber) && range[0] <= range[1]
      && (i === 0 || unverifiedRanges[i - 1][1] + 1 < range[0]))) return false;
    for (const item of folders) {
      if (!item || typeof item.folderId !== 'string' || !item.folderId
        || typeof item.folder !== 'string' || !item.folder || !/^С-\d{2}$/.test(item.rack)
        || !['А', 'Б', null].includes(item.side)
        || ![item.row, item.tier, item.position].every(n => Number.isInteger(n) && n > 0)
        || ![item.x, item.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) return false;
      const place = [item.rack, item.side, `Р${String(item.row).padStart(2,'0')}`,
        `Я${String(item.tier).padStart(2,'0')}`, `П${String(item.position).padStart(3,'0')}`].filter(Boolean).join('-');
      if (item.place !== place || ids.has(item.folderId) || places.has(place)) return false;
      if (item.position > (shelfEnds?.[this.shelfKey(item)] ?? Infinity)) return false;
      ids.add(item.folderId);
      places.add(place);
      if (item.numbers !== undefined && (!Array.isArray(item.numbers) || !item.numbers.length || item.number !== null)) return false;
      const numbers = item.numbers ?? (item.number === null ? [] : [item.number]);
      if (numbers.length) {
        if (item.from !== null || item.to !== null) return false;
        for (const number of numbers) {
          if (!validNumber(number) || exact.has(number)) return false;
          exact.add(number);
        }
      } else if (item.from !== null || item.to !== null) {
        if (!validNumber(item.from) || !validNumber(item.to) || item.from > item.to) return false;
        ranges.push(item);
      }
    }
    ranges.sort((a,b) => a.from - b.from);
    let highest = 0;
    for (const item of ranges) {
      if (highest >= item.from && !unverifiedRanges.some(([from, to]) =>
        from <= item.from && to >= Math.min(highest, item.to))) return false;
      highest = Math.max(highest, item.to);
    }
    return searchableCount > 0 && searchableCount === ranges.length + exact.size;
  },
  shelfKey({rack, side, row, tier}) {
    return [rack, side, row, tier].filter(value => value !== null).join('-');
  },
  requiresAddressCheck(catalog, number) {
    return (catalog.unverifiedRanges ?? []).some(([from, to]) => from <= number && number <= to);
  },
  lookup(catalog, number) {
    const {folders} = catalog;
    const direct = folders.find(folder => folder.number === number || folder.numbers?.includes(number));
    const item = direct ?? (!this.requiresAddressCheck(catalog, number) &&
      folders.find(folder => folder.from !== null && folder.from <= number && number <= folder.to));
    if (!item) return;
    const key = this.shelfKey(item);
    const neighbors = [-1,1].map(offset => folders.find(folder =>
      folder.position === item.position + offset && this.shelfKey(folder) === key) ?? null);
    return {...item, number, neighbors, shelfEnd:catalog.shelfEnds?.[key]};
  }
};
if (typeof module !== 'undefined') module.exports = warehousePackage;

// build.cjs prepends release metadata and package-config.js to this worker.
const scope = self.registration.scope;
const url = name => new URL(name, scope).href;
const resources = Object.keys(release.files);
const cacheName = warehousePackage.cacheKey(release.id);
const ready = url('ready');
const prefix = warehousePackage.cacheKey('');
const clientVersions = new Map();

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function checked(response, name, descriptor) {
  if (!response || response.status !== 200 || response.redirected) throw Error('Missing ' + name);
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  const mime = {js:['text/javascript','application/javascript'], css:['text/css'], html:['text/html'],
    json:['application/json'], jpg:['image/jpeg'], png:['image/png']};
  if (!mime[name.split('.').pop()]?.includes(type)) throw Error('Unexpected type for ' + name);
  const bytes = await response.arrayBuffer();
  if (!bytes.byteLength || await digest(bytes) !== descriptor.files[name]) throw Error('Invalid ' + name);
  if (name === 'catalog.json') {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (!descriptor.privateCatalog || !warehousePackage.validCatalog(data)) {
      throw Error('Invalid catalog');
    }
  }
}

async function validate(cache, descriptor) {
  await Promise.all(Object.keys(descriptor.files).map(async name => checked(await cache.match(url(name)), name, descriptor)));
}

async function inspect(name) {
  try {
    const marker = await caches.match(ready, {cacheName:name});
    if (!marker) return null;
    let descriptor;
    if (name === cacheName) descriptor = release;
    else {
      descriptor = await marker.json();
      if (!descriptor.workingOnly || descriptor.privateCatalog !== release.privateCatalog) return null;
      const {id, ...metadata} = descriptor;
      if (warehousePackage.cacheKey(id) !== name ||
          await digest(new TextEncoder().encode(JSON.stringify(metadata))) !== id) return null;
    }
    await validate(await caches.open(name), descriptor);
    return {cacheName:name, version:descriptor.version, id:descriptor.id, privateCatalog:descriptor.privateCatalog};
  } catch {
    return null;
  }
}

async function previousNames() {
  const names = (await caches.keys()).reverse();
  return names.filter(name => name !== cacheName &&
    (/^warehouse-(single-case|document-package)-shell-(v\d+|[a-f0-9]{64})$/.test(name) || name === 'warehouse-map-03'));
}

// Cache Storage is shared by all projects on the origin. Remove only this scope's
// own shell entries and never touch the separately imported catalog.
async function retainBackup() {
  if (!await inspect(cacheName)) return;
  const owned = new Set([...warehousePackage.resources,'catalog.json','plan.png','photo-request.js','ready'].map(url));
  let retained = false;
  for (const name of await previousNames()) {
    if (!retained && await inspect(name)) {
      retained = true;
      continue;
    }
    const cache = await caches.open(name);
    const entries = (await cache.keys()).filter(key => owned.has(key.url));
    if (!entries.length) continue;
    for (const key of entries) await cache.delete(key);
    if (!(await cache.keys()).length) await caches.delete(name);
  }
}

async function selectRelease() {
  const current = await inspect(cacheName);
  if (current) return current;
  for (const name of await previousNames()) {
    const previous = await inspect(name);
    if (previous) return previous;
  }
  return null;
}

async function download(progress) {
  const existing = await inspect(cacheName);
  if (existing) return existing;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45000);
  try {
    // All network reads must succeed before the first write. A retry fetches every file.
    const responses = await Promise.all(resources.map(async name => {
      const request = new URL(name, scope);
      request.searchParams.set('release', cacheName);
      const response = await fetch(request, {cache:'no-store', signal:controller.signal});
      await checked(response.clone(), name, release);
      return response;
    }));
    const cache = await caches.open(cacheName);
    await cache.delete(ready);
    for (const [index, response] of responses.entries()) {
      await cache.put(url(resources[index]), response);
      progress?.(index + 1, resources.length);
    }
    await validate(cache, release);
    await cache.put(ready, new Response(JSON.stringify(release)));
    return {cacheName, version:release.version, id:release.id, privateCatalog:release.privateCatalog};
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

let pending;
function prepare(progress) {
  if (!pending) pending = download(progress).finally(() => { pending = null; });
  return pending;
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    for (const name of await previousNames()) {
      if (await caches.match(ready, {cacheName:name})) {
        await prepare();
        break;
      }
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => event.waitUntil((async () => {
  await retainBackup().catch(() => {});
  await self.clients.claim();
  for (const tab of await self.clients.matchAll({type:'window'})) {
    if (tab.url.startsWith(scope) && new URL(tab.url).searchParams.has('refresh-map')) {
      void tab.navigate(scope).catch(() => {});
    }
  }
})()));

self.addEventListener('message', event => {
  const port = event.ports[0];
  const action = event.data?.action;
  if (!port || !['prepare','status'].includes(action)) return;
  event.waitUntil((async () => {
    try {
      const active = action === 'prepare'
        ? await prepare((count,total) => port.postMessage({count,total}))
        : await selectRelease();
      if (action === 'prepare') await retainBackup().catch(() => {});
      if (active && event.source?.id) clientVersions.set(event.source.id, active);
      port.postMessage({active});
    } catch {
      port.postMessage({active:null});
    }
  })());
});

function recoveryPage() {
  return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<p>Подключитесь к интернету и повторите подготовку телефона.</p><a href="./">Повторить</a>',
    {headers:{'Content-Type':'text/html; charset=utf-8'}});
}

// A cached HTML page alone cannot display preparation if a required script was lost.
async function bootstrap(request, name) {
  const saved = await caches.match(url(name), {cacheName});
  if (saved) {
    try {
      await checked(saved.clone(), name, release);
      if (name === 'index.html') {
        await Promise.all(resources.filter(file => file.endsWith('.js')).map(async file =>
          checked(await caches.match(url(file), {cacheName}), file, release)));
      }
      return saved;
    } catch { /* the network may have a good replacement */ }
  }
  try {
    const response = await fetch(request);
    if (!response.ok) throw Error();
    return response;
  } catch {
    if (name !== 'index.html') return Response.error();
    return recoveryPage();
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const navigation = request.mode === 'navigate';
  const lab = new URL(request.url).pathname === new URL(url('navigation.html')).pathname;
  const name = navigation ? (lab ? 'navigation.html' : 'index.html') : request.url.slice(scope.length);
  if (!resources.includes(name)) return;
  event.respondWith((async () => {
    if (navigation && clientVersions.size > 20) {
      const live = new Set((await self.clients.matchAll()).map(client => client.id));
      for (const id of clientVersions.keys()) if (!live.has(id)) clientVersions.delete(id);
    }
    const active = (!navigation && clientVersions.get(event.clientId)) || await selectRelease();
    if (!active) return bootstrap(request, name);
    const client = navigation ? event.resultingClientId : event.clientId;
    if (client) clientVersions.set(client, active);
    const cached = await caches.match(url(name), {cacheName:active.cacheName});
    return cached || Response.error();
  })());
});
