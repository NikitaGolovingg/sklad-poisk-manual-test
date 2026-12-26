const folderIcon = `<svg class="folder-icon" viewBox="0 0 144 112" aria-hidden="true">
  <defs><linearGradient id="folder" x2="0" y2="1"><stop stop-color="#92c0f9"/><stop offset="1" stop-color="#d4e8fc"/></linearGradient></defs>
  <path fill="#448ff1" d="M15 20q0-10 11-10h38l10 9h43q10 0 10 10v58H15z"/>
  <path fill="url(#folder)" d="M11 30h115q10 0 9 10l-7 52q-1 10-11 10H22q-9 0-10-10L5 40q-1-10 6-10"/>
  <circle cx="80" cy="65" r="20" fill="#8cb9ee" stroke="white" stroke-width="9"/>
  <circle cx="80" cy="65" r="20" fill="none" stroke="#0644b3" stroke-width="6"/>
  <path d="m96 81 22 22" stroke="#0644b3" stroke-width="10" stroke-linecap="round"/>
</svg>`;
const app = document.querySelector('#app');
const backButton = document.querySelector('.header-back');
const homeButton = document.querySelector('.brand-home');
const trail = [];
let currentScreen = 'preparation';
let catalog;
let record;
let usingImportedCatalog = false;
const importedCatalogCache = 'warehouse-imported-catalog-v1';
const importedCatalogKey = new URL('./local-catalog', location.href);
const importRequiredKey = 'warehouse-require-import:' + importedCatalogKey.href;

function homeScreen() {
  return `<section class="search-screen manual-home">${folderIcon}<h1 data-screen-heading tabindex="-1">Складской поисковик</h1>
    ${singleAction('Найти дело','search','search')}
    ${singleAction('Собрать подборку дел','manual-choice','folder')}
    ${catalogImportControls()}</section>`;
}

function searchScreen(manual = false) {
  return `<section class="search-screen ${manual ? 'editing manual-search has-bottom-action' : ''}">
    ${manual ? '' : folderIcon}
    <h1 data-screen-heading tabindex="-1">${manual ? 'Добавить дело' : 'Поиск дела на складе'}</h1>
    <p id="hint">Введите номер дела<br>от 6 до 210300</p>
    <form novalidate>
      <div class="search-field">
        ${singleIcon('search')}
        <input id="number" type="text" inputmode="numeric" enterkeyhint="search" autocomplete="off"
          placeholder="Номер дела" aria-label="Номер дела" aria-describedby="hint error">
        <button type="button" class="clear-query" aria-label="Очистить поиск">${manual ? singleIcon('cross') : '×'}</button>
      </div>
      <button type="submit" class="primary single-action" ${manual ? '' : 'hidden'}>Найти</button>
      <p id="error" class="notice-error" role="alert"></p>
    </form>
    <div id="preview" aria-live="polite"></div>
    ${manual ? `<div class="bottom-action"><div class="bottom-action-inner"><button type="button" class="primary single-action" data-action="manual-list" ${manualItems(manualState?.active).length ? '' : 'disabled'}>${singleIcon('layers')}В подборку</button></div></div>` : catalogImportControls()}
  </section>`;
}

function catalogImportControls() {
  return `<div class="catalog-import">
      <button type="button" class="catalog-import-button" data-action="import-catalog">Импорт каталога</button>
      <input type="file" id="catalog-file" accept=".json,application/json" hidden>
      <p class="catalog-status" role="status">${usingImportedCatalog ? 'Используется импортированный каталог' : ''}</p>
    </div>`;
}

function syncHeader() {
  homeButton.disabled = !catalog;
  backButton.hidden = currentScreen === 'preparation'
    || currentScreen === 'home';
  const badge = document.querySelector('.header-batch');
  badge.hidden = currentScreen !== 'recognition' && !['manual-search','manual-list','manual-location','manual-return'].includes(currentScreen);
  badge.disabled = !manualItems(manualState?.active).length;
  const remaining = manualRemaining(manualState?.active);
  badge.querySelector('span').textContent = remaining;
  badge.setAttribute('aria-label','Подборка дел, осталось ' + remaining);
}

function goBack() {
  if (currentScreen==='recognition' && recognitionBack()) return;
  if (!catalog) return;
  closeCaseContextMenu();
  const previous = trail.pop();
  if (!previous) {
    render('home',{focus:false});
    homeButton.focus({preventScroll:true});
    return;
  }
  currentScreen = previous.screen;
  if (currentScreen === 'recognition' || currentScreen === 'manual-route' || currentScreen === 'manual-list' || currentScreen === 'manual-choice') app.innerHTML = views[currentScreen]();
  else app.replaceChildren(previous.content);
  syncHeader();
  window.scrollTo(0,previous.scrollY);
  if (previous.mapScroll) app.querySelector('.map').scrollTo(previous.mapScroll.x,previous.mapScroll.y);
  if (previous.focusSelector) app.querySelector(previous.focusSelector)?.focus({preventScroll:true});
}
backButton.addEventListener('click', goBack);
homeButton.addEventListener('click', () => {
  if (catalog) render('home',{focus:false});
});
document.querySelector('.header-batch').addEventListener('click',showManualList);

// Pixel bounds of the five three-bay racks in the right bank of plan.jpg (1930 × 1320).
const rackPlanTops = {'С-01':852, 'С-02':921, 'С-03':993, 'С-04':1065, 'С-05':1134};
// Centers of the four bays, from left to right on the plan.
const fourBayCenters = [1206, 1264, 1320, 1376];
const leftBankTops = {'С-07':795, 'С-08':866, 'С-09':936, 'С-10':1005, 'С-11':1076};
// For single-sided racks list the bay centers as seen by someone facing the shelves.
const singleSidedBays = {
  'С-06': {x:fourBayCenters, y:774},
  'С-12': {x:[...fourBayCenters].reverse(), y:1162},
  'С-13': {x:fourBayCenters, y:1194},
  'С-14': {x:[1380, 1330, 1280], y:1237},
  'С-15': {x:[1217, 1167, 1117], y:1238}
};
function mapPoint(item) {
  const singleSided = singleSidedBays[item.rack];
  const singleX = singleSided?.x[item.row - 1];
  if (item.side === null && Number.isFinite(singleX))
    return {x:singleX / 1930, y:singleSided.y / 1320, approximate:false};
  const leftTop = leftBankTops[item.rack];
  if (Number.isFinite(leftTop) && ['А','Б'].includes(item.side) && [1,2,3,4].includes(item.row)) {
    const bay = item.side === 'А' ? 4 - item.row : item.row - 1;
    return {x:fourBayCenters[bay] / 1930, y:(leftTop + (item.side === 'А' ? 14 : 43)) / 1320, approximate:false};
  }
  const top = rackPlanTops[item.rack];
  if (!Number.isFinite(top)) return {x:item.x, y:item.y, approximate:true};
  if (!['А','Б'].includes(item.side) || ![1,2,3].includes(item.row))
    return {x:1570 / 1930, y:(top + 29) / 1320, approximate:true};
  const bay = item.side === 'А' ? 3 - item.row : item.row - 1;
  return {x:(1515 + 56 * bay) / 1930, y:(top + (item.side === 'А' ? 15 : 44)) / 1320, approximate:false};
}

function warehouseMap(item) {
  const {x, y, approximate} = mapPoint(item);
  const rack = rackWithSide(item);
  const pin = `<span class="pin" style="left:${x * 100}%;top:${y * 100}%"
    role="img" aria-label="${approximate ? `Примерное расположение стеллажа ${rack}` : `Дело № ${singleText(item.number)}, стеллаж ${rack}, ряд ${singleText(item.row)}`}">
    <svg viewBox="0 0 28 44" aria-hidden="true"><path fill="#ed0000" d="M14 44C11 29 0 22 0 14a14 14 0 1 1 28 0c0 8-11 15-14 30Z"/><circle cx="14" cy="14" r="5" fill="white"/></svg>
  </span>`;
  return `<section class="warehouse-map"><div class="map"><div class="map-layer"><img src="plan.jpg" alt="Схема рабочей зоны склада">${pin}</div></div>
    <button type="button" class="zoom-map" aria-pressed="false" aria-label="Увеличить схему">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6m0-6-7 7M10 20H4v-6m0 6 7-7"/></svg>
    </button></section>${approximate ? `<p class="map-accuracy">Примерно: стеллаж ${rack}, ряд на схеме не уточнён.</p>` : ''}`;
}

function toggleMap(button) {
  const view = button.previousElementSibling;
  const enlarged = view.classList.toggle('enlarged');
  button.setAttribute('aria-pressed', String(enlarged));
  button.setAttribute('aria-label', enlarged ? 'Показать целиком' : 'Увеличить схему');
  view.firstElementChild.style.width = enlarged ? '300%' : '100%';
  if (enlarged && !view.dataset.touchReady) enableMapGestures(view);
  if (enlarged) {
    const marker = view.querySelector('.pin');
    view.scrollTo(marker.offsetLeft - view.clientWidth / 2, marker.offsetTop - view.clientHeight / 2);
  } else view.scrollTo(0,0);
}

function enableMapGestures(view) {
  view.dataset.touchReady = 'true';
  const layer = view.firstElementChild;
  let previous;
  function sample(touches) {
    const a = touches[0], b = touches[1] || a;
    const rect = view.getBoundingClientRect();
    return {x:(a.clientX+b.clientX)/2-rect.left, y:(a.clientY+b.clientY)/2-rect.top,
      distance:Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)};
  }
  let moved = false;
  view.addEventListener('touchstart', event => {
    if (!view.classList.contains('enlarged')) return;
    previous = sample(event.touches);
    moved = event.touches.length > 1;
  }, {passive:true});
  view.addEventListener('touchmove', event => {
    if (!previous || !view.classList.contains('enlarged')) return;
    event.preventDefault();
    const now = sample(event.touches);
    const oldScale = layer.getBoundingClientRect().width / view.clientWidth;
    const scale = previous.distance && now.distance
      ? Math.max(1, Math.min(6, oldScale * now.distance / previous.distance)) : oldScale;
    const left = (view.scrollLeft + previous.x) * scale / oldScale - now.x;
    const top = (view.scrollTop + previous.y) * scale / oldScale - now.y;
    layer.style.width = scale * 100 + '%';
    view.scrollTo(left, top);
    moved = true;
    previous = now;
  }, {passive:false});
  function finish(event) {
    if (!previous) return;
    if (moved && event.cancelable) event.preventDefault();
    previous = event.touches.length ? sample(event.touches) : null;
  }
  view.addEventListener('touchend', finish, {passive:false});
  view.addEventListener('touchcancel', finish, {passive:false});
}
const views = {
  recognition:recognitionView,
  home:homeScreen,
  search: searchScreen,
  'manual-choice':manualChoice,
  'manual-search':() => searchScreen(true),
  'manual-list':manualList,
  'manual-route':routeScreen,
  'manual-location':manualLocation,
  'manual-return':manualReturn,
  'manual-done':manualDone,
  'single-location': () => singleLocation(record),
  'single-return': () => singleReturn(record),
  'single-done': () => singleDone(record)
};

function render(screen, {focus = true, from} = {}) {
  closeCaseContextMenu();
  if (screen === 'home' || (screen === 'search' && currentScreen !== 'home')) {
    trail.length = 0;
    record = null;
  } else {
    const map = app.querySelector('.map');
    trail.push({
      screen:currentScreen, content:currentScreen==='recognition' ? null : app.firstElementChild, scrollY:window.scrollY,
      mapScroll:map && {x:map.scrollLeft,y:map.scrollTop}, focusSelector:from
    });
  }
  if (currentScreen==='recognition') releaseRecognitionView();
  currentScreen = screen;
  app.innerHTML = views[screen]();
  syncHeader();
  window.scrollTo(0,0);
  if (focus) app.querySelector('[data-screen-heading]')?.focus({preventScroll:true});
}

function showPreparation(content) {
  closeCaseContextMenu();
  currentScreen = 'preparation';
  app.innerHTML = `<section class="preparation-card">${content}</section>`;
  syncHeader();
}

function clearResult(input) {
  input.closest('.search-screen').classList.remove('single-search-with-result');
  app.querySelector('#preview').replaceChildren();
  app.querySelector('#error').textContent = '';
  input.removeAttribute('aria-invalid');
  record = null;
  manualResult = null;
}

function openSearch(input) {
  const screen = input.closest('.search-screen');
  if (screen.classList.contains('editing')) return;
  screen.classList.add('editing');
  screen.querySelector('[type=submit]').hidden = false;
  syncHeader();
}

app.addEventListener('submit', async event => {
  const input = event.target.querySelector('#number');
  if (!input) return;
  event.preventDefault();
  if (!catalog) return;
  openSearch(input);
  const value = input.value.trim();
  clearResult(input);
  if (usingImportedCatalog) {
    const current = catalog;
    let saved;
    try {
      const response = await caches.match(importedCatalogKey, {cacheName:importedCatalogCache});
      saved = await response?.json();
    } catch { /* Restore through the import screen below. */ }
    if (catalog !== current || !input.isConnected || value !== input.value.trim()) return;
    if (!warehousePackage.validCatalog(saved)) return requireCatalog();
    catalog = saved;
  }
  const valid = /^\d+$/.test(value) && Number(value) >= 6 && Number(value) <= 210300;
  const match = valid && warehousePackage.lookup(catalog, Number(value));
  if (valid && currentScreen === 'manual-search') {
    if (match) input.blur();
    return manualSearchResult(Number(value), match);
  }
  if (match) {
    record = match;
    input.blur();
    input.closest('.search-screen').classList.add('single-search-with-result');
    app.querySelector('#preview').innerHTML = singleResult(match);
    if (manualAlreadyOut(Number(value))) app.querySelector('#error').textContent = 'Дело уже изъято.';
    return;
  }
  if (!valid) input.setAttribute('aria-invalid','true');
  app.querySelector('#error').textContent = valid ? (warehousePackage.requiresAddressCheck(catalog, Number(value))
    ? 'Место хранения этого дела требует сверки.' : 'Дело не найдено в загруженном каталоге')
    : value ? 'Введите целый номер от 6 до 210300.' : 'Введите номер дела.';
});

app.addEventListener('input', event => {
  if (event.target.id === 'number') clearResult(event.target);
});
app.addEventListener('focusin', event => {
  if (event.target.id === 'number') openSearch(event.target);
});
app.addEventListener('touchend', event => {
  const input = event.target.closest('#number');
  if (!input || event.changedTouches.length !== 1 || input.closest('.editing')) return;
  event.preventDefault();
  openSearch(input);
  input.focus({preventScroll:true});
}, {passive:false});
app.addEventListener('click', event => {
  const addressHelp = event.target.closest('.address-help');
  if (addressHelp) {
    const explanation = document.getElementById(addressHelp.getAttribute('aria-controls'));
    explanation.hidden = !explanation.hidden;
    addressHelp.setAttribute('aria-expanded', String(!explanation.hidden));
    return;
  }
  const clear = event.target.closest('.clear-query');
  if (clear) {
    const input = clear.form.querySelector('#number');
    input.value = '';
    clearResult(input);
    input.focus({preventScroll:true});
    return;
  }
  const zoom = event.target.closest('.zoom-map');
  if (zoom) {
    toggleMap(zoom);
    return;
  }
  const actionButton = event.target.closest('[data-action]');
  const action = actionButton?.dataset.action;
  if (action?.startsWith('scan-')) return handleScan(actionButton);
  if (action?.startsWith('manual-')) return handleManualAction(actionButton);
  if (action === 'prepare' && currentScreen === 'preparation') prepare();
  else if (action === 'import-catalog') app.querySelector('#catalog-file').click();
  else if (action === 'search' && catalog) render('search',{focus:false});
  else if (action === 'home' && catalog) render('home',{focus:false});
  else if (record && Object.hasOwn(views,action)) render(action,{from:`[data-action="${action}"]`});
});

app.addEventListener('change', async event => {
  const input = event.target;
  if (input.name === 'manual-pick') return updateManualPick();
  if (input.id !== 'catalog-file' || !input.files.length) return;
  const file = input.files[0];
  const button = app.querySelector('[data-action=import-catalog]');
  const status = app.querySelector('.catalog-status');
  button.disabled = true;
  status.textContent = 'Проверяем каталог…';
  try {
    let imported;
    try {
      imported = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    } catch {
      throw new Error('Файл не удалось прочитать. Выберите каталог в формате JSON.');
    }
    if (imported?.schema !== 2 || !warehousePackage.validCatalog(imported))
      throw new Error('Каталог не прошёл проверку. Выберите JSON, выгруженный из реестра.');
    try {
      const local = await caches.open(importedCatalogCache);
      await local.put(importedCatalogKey, new Response(JSON.stringify(imported)));
    } catch {
      throw new Error('Не удалось сохранить каталог на телефоне. Проверьте свободное место.');
    }
    catalog = imported;
    usingImportedCatalog = true;
    await retainManualCatalog(imported).catch(() => { manualStorageError = true; });
    await loadManualState();
    await initializeWarehouseRoute();
  await restoreRecognition();
    try { localStorage.setItem(importRequiredKey, 'yes'); } catch { /* Optional pilot guard. */ }
    document.querySelector('#app-status').textContent = 'Готово к работе без интернета';
    render('home',{focus:false});
    void prepareRecognitionPack();
    app.querySelector('.catalog-import-button').focus({preventScroll:true});
  } catch (error) {
    status.textContent = error.message + (catalog ? ' Текущий каталог сохранён.' : '');
  } finally {
    button.disabled = false;
    input.value = '';
  }
});

function requireCatalog() {
  catalog = null;
  usingImportedCatalog = false;
  record = null;
  trail.length = 0;
  document.querySelector('#app-status').textContent = '';
  showPreparation(`<h1>Нужен рабочий каталог</h1>
    <p>Выберите файл JSON с данными склада. После импорта поиск будет доступен без интернета.</p>
    ${singleAction('Импорт каталога','import-catalog','download')}
    <input type="file" id="catalog-file" accept=".json,application/json" hidden>
    <p class="catalog-status notice-error" role="alert"></p>`);
}

async function loadCatalog(active) {
  try {
    const saved = await caches.match(importedCatalogKey, {cacheName:importedCatalogCache});
    if (saved) {
      const imported = await saved.json();
      if (!warehousePackage.validCatalog(imported)) return false;
      catalog = imported;
      usingImportedCatalog = true;
      try { localStorage.setItem(importRequiredKey, 'yes'); } catch { /* Optional pilot guard. */ }
      return true;
    }
    if (active.privateCatalog && !localStorage.getItem(importRequiredKey)) {
      const response = await caches.match('catalog.json', {cacheName:active.cacheName});
      const downloaded = await response.json();
      if (warehousePackage.validCatalog(downloaded)) {
        catalog = downloaded;
        usingImportedCatalog = false;
        return true;
      }
    }
  } catch {
    // Missing or unreadable local data must never open search.
  }
  return false;
}

// The same worker code verifies installs, upgrades and offline restarts.
function workerRelease(action, progress) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => finish(null), 55000);
    function finish(active) {
      clearTimeout(timer);
      channel.port1.close();
      if (active) resolve(active);
      else reject(Error('Offline package unavailable'));
    }
    channel.port1.onmessage = ({data}) => {
      if (data.count) progress?.(data.count, data.total);
      else finish(data.active);
    };
    navigator.serviceWorker.controller.postMessage({action}, [channel.port2]);
  });
}

async function startRelease(active) {
  warehousePackage.cacheName = active.cacheName;
  warehousePackage.diagnostics = () => ({
    version:active.version, release:active.id, cacheName:active.cacheName,
    source:!catalog ? 'missing' : usingImportedCatalog ? 'import' : 'private',
    revision:catalog?.revision ?? null
  });
  if (!await loadCatalog(active)) return requireCatalog();
  await retainManualCatalog(catalog).catch(() => { manualStorageError = true; });
  await loadManualState();
  await initializeWarehouseRoute();
  await restoreRecognition();
  render('home',{focus:false});
  void prepareRecognitionPack();
  void syncManualEvents();
}

async function prepare() {
  showPreparation('<h1>Подготовка телефона</h1><p role="status">Загрузка полного комплекта…</p>');
  try {
    await navigator.serviceWorker.register('sw.js',{updateViaCache:'none'});
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve, reject) => {
        const workers = navigator.serviceWorker;
        function check() {
          if (!workers.controller) return;
          clearTimeout(timer);
          workers.removeEventListener('controllerchange', check);
          resolve();
        }
        const timer = setTimeout(() => {
          workers.removeEventListener('controllerchange', check);
          reject(new Error('Service worker did not take control'));
        }, 10000);
        workers.addEventListener('controllerchange', check);
        check();
      });
    }
    const status = app.querySelector('[role=status]');
    const active = await workerRelease('prepare', (count,total) => {
      status.textContent = 'Сохранено ' + count + ' из ' + total;
    });
    await startRelease(active);
    if (catalog) document.querySelector('#app-status').textContent = 'Готово к работе без интернета';
  } catch {
    showPreparation('<h1>Подготовка телефона</h1><p class="notice-error" role="alert">Не удалось сохранить комплект. Проверьте подключение и свободное место, затем повторите загрузку.</p>'
      + singleAction('Повторить загрузку','prepare','download'));
  }
}

async function openApp() {
  try {
    if (navigator.serviceWorker?.controller) {
      await startRelease(await workerRelease('status'));
      return;
    }
  } catch {
    // Safari may have removed the offline files.
  }
  showPreparation('<h1>Подготовка телефона</h1><p>Скачайте приложение через интернет. Для поиска понадобится рабочий каталог склада.</p>'
    + singleAction('Скачать весь комплект','prepare','download'));
}

if ('serviceWorker' in navigator && navigator.onLine) {
  navigator.serviceWorker.getRegistration().then(registration => registration?.update()).catch(() => {});
}
openApp();
