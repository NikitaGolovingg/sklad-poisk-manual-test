// One transaction commits the session, case states, event journal and outbox together.
const manualKey = new URL('.',location.href).pathname;
let manualState;
let manualWritePending = false;
let manualStorageError = false;
let manualOperationId;
let manualFromCase;
let manualResult;
let manualSummary;
const manualDb = new Promise((resolve,reject) => {
  const request = indexedDB.open('warehouse-manual-sessions-v1',1);
  request.onupgradeneeded = () => request.result.createObjectStore('state');
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error('IndexedDB upgrade blocked'));
}).catch(() => null);

function initialManualState() {
  return {device:crypto.randomUUID(), sequence:0, active:null, completed:[], extracted:{}, journal:[], queue:[]};
}

async function loadManualState() {
  const db = await manualDb;
  if (!db) return (manualStorageError = true);
  return new Promise(resolve => {
    const request = db.transaction('state').objectStore('state').get(manualKey);
    request.onsuccess = () => {
      manualState = request.result ?? initialManualState();
      resolve();
    };
    request.onerror = () => { manualStorageError = true; resolve(); };
  });
}

async function retainManualCatalog(catalogData) {
  const db = await manualDb;
  if (!db) return;
  await new Promise((resolve,reject) => {
    const tx = db.transaction('state','readwrite');
    tx.objectStore('state').put(catalogData,'catalog:'+manualKey);
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
  });
}

async function manualTransaction(change) {
  const db = await manualDb;
  if (!db) throw Error('Локальное хранилище недоступно.');
  return new Promise((resolve,reject) => {
    const transaction = db.transaction('state','readwrite');
    const store = transaction.objectStore('state');
    const request = store.get(manualKey);
    let next;
    let result;
    let failure;
    request.onsuccess = () => {
      try {
        next = request.result ?? manualState ?? initialManualState();
        const sequence = next.sequence;
        result = change(next);
        if (next.active && sequence !== next.sequence) {
          // A navigation fault must never roll back a real folder return.
          try { updateSessionRoute(next); }
          catch {
            const nav=next.active.navigation;
            next.active.navigation={sessionId:next.active.id,routeId:nav?.routeId,revision:nav?.revision,
              lastConfirmedNodeId:nav?.lastConfirmedNodeId,skippedFolderIds:nav?.skippedFolderIds,
              stage:'error',needsRecalculation:true,error:'ROUTE_UPDATE_FAILED',stops:[],segments:[]};
          }
        }
        store.put(next,manualKey);
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => {
      manualState = next;
      resolve(result);
      scheduleWarehouseRoute(next.active);
    };
    transaction.onabort = () => reject(failure ?? transaction.error ?? Error('Не удалось сохранить изменение.'));
  });
}

const manualItems = session => session?.items ?? [];
const manualRemaining = session => manualItems(session).filter(item => item.status === 'waiting' || item.status === 'started'
  || (item.status === 'missing' && manualOpenOp(item,session))).length;
const manualPending = session => (session?.operations ?? []).filter(op => op.status === 'pending');
const manualCanFinish = session => manualItems(session).length && !manualRemaining(session) && !manualPending(session).length;
const manualItem = number => manualState?.active?.items.find(item => item.number === number);
const manualOpenOp = (item,session = manualState?.active) => manualPending(session).find(op => op.folderId === item?.match?.folderId);
const manualAlreadyOut = number => Boolean(manualState?.extracted[number] || catalog?.caseStates?.[number] === 'extracted');
const manualButton = (label,action,attrs = '') =>
  `<button type="button" class="photo-button" data-action="${action}" ${attrs}>${label}</button>`;

function manualEvent(state,session,type,detail = {}) {
  const event = {id:crypto.randomUUID(), sessionId:session.id, deviceId:state.device,
    sequence:++state.sequence, type, at:new Date().toISOString(), ...detail};
  state.journal.push(event);
  state.queue.push({eventId:event.id,sessionId:session.id,status:'pending',attempts:0});
  return event.id;
}

function addManualItem(state,result) {
  const {number,match} = result;
  if (!match) throw Error('Для добавления дела нужен подтверждённый адрес.');
  if (state.extracted[number] || catalog?.caseStates?.[number] === 'extracted') throw Error('Дело уже изъято.');
  if (!state.active) {
    state.active = {id:crypto.randomUUID(),source:'manual',mode:'free_order',createdAt:new Date().toISOString(),items:[],operations:[]};
    manualEvent(state,state.active,'session_created');
  }
  const session = state.active;
  if (session.items.some(item => item.number === number)) return;
  const at = new Date().toISOString();
  session.items.push({number,match,status:'waiting',addedAt:at});
  manualEvent(state,session,'case_added',{number,folderId:match.folderId});
}

function beginManualOperation(state,number,numbers) {
  const session = state.active;
  const first = session?.items.find(item => item.number === number);
  const folderId = first?.match?.folderId;
  if (!folderId || !numbers.length || manualPending(session).some(op => op.folderId === folderId)) throw Error('Операция с этой папкой уже начата или недоступна.');
  const selected = numbers.map(value => session.items.find(item => item.number === value));
  if (selected.some(item => item?.status !== 'waiting' || item.match.folderId !== folderId || state.extracted[item.number]))
    throw Error('Состав подборки изменился. Откройте дело повторно.');
  const operation = {id:crypto.randomUUID(),folderId,match:first.match,status:'pending',startedAt:new Date().toISOString(),
    cases:selected.map(item => ({number:item.number,result:'extracted'}))};
  for (const item of selected) { item.status = 'started'; item.operationId = operation.id; }
  session.operations.push(operation);
  manualEvent(state,session,'extraction_started',{operationId:operation.id,folderId,numbers});
  return operation.id;
}

function finishManualOperation(state,id) {
  const session = state.active;
  const op = manualPending(session).find(value => value.id === id);
  if (!op) throw Error('Возврат уже подтверждён или операция отменена.');
  if (op.cases.some(entry => entry.result === 'extracted' && state.extracted[entry.number])) throw Error('Дело уже зарегистрировано как изъятое.');
  op.status = 'returned';
  op.returnedAt = new Date().toISOString();
  manualEvent(state,session,'folder_return_confirmed',{operationId:id,folderId:op.folderId});
  for (const entry of op.cases) {
    const item = session.items.find(value => value.number === entry.number);
    item.status = entry.result;
    item.operationId = id;
    item.processedAt = op.returnedAt;
    if (entry.result === 'extracted') state.extracted[item.number] = {folderId:op.folderId, at:op.returnedAt};
    item.resultEventId = manualEvent(state,session,entry.result === 'extracted' ? 'case_extracted' : 'case_not_found',
      {operationId:id,number:item.number,folderId:op.folderId});
  }
}

function manualResumeCard(session) {
  const total = manualItems(session).length;
  const remaining = manualRemaining(session);
  const rows = [
    ['layers','Всего дел',total],
    ['circle-check','Обработано',total - remaining],
    ['clock','Осталось',remaining],
    ['reply','Папок к возврату',manualPending(session).length]
  ];
  return `<article class="manual-resume-card" aria-labelledby="manual-resume-title">
    <div class="manual-resume-intro">
      <div class="manual-resume-art" aria-hidden="true"><div class="manual-resume-folders"><span></span><span></span><span></span></div></div>
      <div><h2 id="manual-resume-title">Незавершённая сессия</h2><p>Продолжите работу с ранее начатой подборкой</p></div>
    </div>
    <dl class="manual-resume-counts">${rows.map(([icon,label,value]) => `<div><dt>${singleIcon(icon)}<span>${label}</span></dt><dd>${value}</dd></div>`).join('')}</dl>
    ${singleAction('Продолжить сессию','manual-list','folder')}
  </article>`;
}

function manualChoice() {
  const session = manualState?.active;
  return `<section class="photo-screen manual-chooser ${session ? 'manual-resume' : 'manual-methods'}"><h1 data-screen-heading tabindex="-1">Собрать подборку дел</h1>
    ${session ? manualResumeCard(session) : `<p class="manual-methods-intro">Выберите способ добавления дел</p>
    <div class="manual-methods-list">
      <button class="manual-choice" type="button" data-action="manual-search">
        <span class="manual-choice-icon">${singleIcon('keyboard')}</span>
        <span class="manual-choice-copy"><strong>Ввести вручную</strong><small>Поиск и добавление дел <span>по номеру</span></small></span>
        ${singleIcon('chevron')}
      </button>
      <button class="manual-choice" type="button" disabled>
        <span class="manual-choice-icon">${singleIcon('camera')}</span>
        <span class="manual-choice-copy"><strong>По фото или файлу</strong><small>Распознавание номеров дел</small></span>
        ${singleIcon('chevron')}
      </button>
    </div>`}
    <p data-manual-status role="status">${manualStorageError ? 'Локальное хранилище недоступно.' : ''}</p>
  </section>`;
}

function manualResultView({number,match}) {
  if (!match) {
    const message = warehousePackage.requiresAddressCheck(catalog,number) ? 'Адрес требует сверки' : 'Не найдено в базе данных';
    return `<article class="manual-result manual-result-missing">
      <div class="single-card-title">${singleIcon('document')}<strong>Дело № ${number}</strong></div>
      <p role="status">${message}</p>
      ${manualAlreadyOut(number) ? '<p class="notice-error">Дело уже изъято.</p>' : ''}
    </article>`;
  }
  const added = manualItem(number);
  const unavailable = manualAlreadyOut(number);
  const add = added ? `<span class="manual-added" role="img" aria-label="Уже в подборке">${singleIcon('tick')}</span>` :
    unavailable ? '' : `<button class="manual-add" type="button" aria-label="Добавить дело ${number}" data-action="manual-add">${singleIcon('plus')}</button>`;
  return `<article class="manual-result single-card${added ? ' manual-result-added' : ''}">
    <div class="single-card-title">${singleIcon('document')}<strong>Дело № ${number}</strong>${add}</div>
    ${locationRows([['folder','Папка',folderRange(match.folder)], ['layers','Секция',sectionValue(match)]])}
    ${unavailable ? '<p class="notice-error">Дело уже изъято.</p>' : ''}
    <p data-manual-status role="status"></p></article>`;
}

function manualCaseActions(item,session = manualState?.active) {
  const [badge,extra] = manualCardState(item,session);
  if (badge === 'pending') {
    if (extra === 'missing') return ['retry'];
    // A previous extraction cannot be revised until the shared folder is back.
    return item.status === 'extracted' ? ['cancel'] : ['cancel','missing'];
  }
  if (badge === 'missing') return ['retry'];
  if (badge === 'returned') return ['correct'];
  if (badge === 'no-address') return ['remove'];
  return ['remove','missing'];
}

const caseContextLabels = {
  remove:['trash','Удалить из подборки'], missing:['circle-cross','Не найдено'], cancel:['return','Отменить изъятие'],
  retry:['retry','Повторить поиск'], correct:['pencil','Исправить результат']
};
let caseContextMenu;

function closeCaseContextMenu(restoreFocus = false) {
  if (!caseContextMenu) return;
  const {panel,trigger} = caseContextMenu;
  caseContextMenu = null;
  panel.remove();
  trigger.setAttribute('aria-expanded','false');
  trigger.removeAttribute('aria-controls');
  if (restoreFocus && trigger.isConnected) trigger.focus({preventScroll:true});
}

function openCaseContextMenu(trigger) {
  const number = Number(trigger.dataset.contextCase);
  const alreadyOpen = caseContextMenu?.number === number;
  closeCaseContextMenu(alreadyOpen);
  if (alreadyOpen) return;
  const item = manualItem(number);
  const actions = item ? manualCaseActions(item) : [];
  if (!actions.length) return;

  const panel = document.createElement('div');
  panel.className = 'case-context-menu';
  panel.id = 'case-context-menu';
  panel.setAttribute('role','group');
  panel.setAttribute('aria-label',`Действия по делу ${number}`);
  panel.innerHTML = actions.map(action => {
    const [icon,label] = caseContextLabels[action];
    return `<button type="button" data-action="manual-${action}" data-number="${number}" data-session="${manualState.active.id}" data-sequence="${manualState.sequence}">${singleIcon(icon)}<span>${label}</span></button>`;
  }).join('');

  const viewport = window.visualViewport;
  const gap = 6;
  const left = (viewport?.offsetLeft ?? 0) + gap;
  const width = (viewport?.width ?? document.documentElement.clientWidth) - 2 * gap;
  const viewportTop = viewport?.offsetTop ?? 0;
  const top = Math.max(viewportTop, document.querySelector('#title').getBoundingClientRect().bottom) + gap;
  const dock = trigger.closest('.manual-list').querySelector('.bottom-action').getBoundingClientRect();
  const bottom = Math.min(viewportTop + (viewport?.height ?? window.innerHeight),dock.top) - gap;
  if (bottom <= top || width <= 0) return;

  panel.style.maxWidth = `${width}px`;
  panel.style.maxHeight = `${bottom - top}px`;
  document.body.append(panel);
  const anchor = trigger.getBoundingClientRect();
  const bounds = panel.getBoundingClientRect();
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - bounds.height;
  const preferredTop = below + bounds.height <= bottom ? below : above;
  panel.style.left = `${Math.max(left,Math.min(anchor.right - bounds.width,left + width - bounds.width))}px`;
  panel.style.top = `${Math.max(top,Math.min(preferredTop,bottom - bounds.height))}px`;
  caseContextMenu = {number,trigger,panel};
  trigger.setAttribute('aria-expanded','true');
  trigger.setAttribute('aria-controls',panel.id);
  panel.firstElementChild.focus({preventScroll:true});
}

document.addEventListener('click',event => {
  const trigger = event.target.closest('.manual-more');
  if (trigger) return openCaseContextMenu(trigger);
  if (!caseContextMenu) return;
  const action = event.target.closest('.case-context-menu button');
  if (action) {
    closeCaseContextMenu(true);
    handleManualAction(action);
  } else closeCaseContextMenu();
});
document.addEventListener('keydown',event => {
  if (event.key !== 'Escape' || !caseContextMenu) return;
  event.preventDefault();
  closeCaseContextMenu(true);
});
document.addEventListener('scroll',event => {
  if (event.target !== caseContextMenu?.panel) closeCaseContextMenu();
},true);
window.addEventListener('resize',() => closeCaseContextMenu());
window.visualViewport?.addEventListener('resize',() => closeCaseContextMenu());
window.visualViewport?.addEventListener('scroll',() => closeCaseContextMenu());

function manualCardState(item,session) {
  const pending = manualOpenOp(item,session);
  if (pending) {
    const badges = ['pending'];
    if (item.status === 'missing' || pending.cases.some(entry => entry.number === item.number && entry.result === 'missing')) {
      badges.push('missing');
    }
    return badges;
  }
  if (item.status === 'missing') return ['missing'];
  if (item.status === 'no-address') return ['no-address'];
  if (item.status === 'extracted' && session.operations.some(op => op.id === item.operationId && op.status === 'returned')) {
    return ['returned'];
  }
  return ['shelf'];
}

const manualBadge = {
  shelf:['rack','На полке'], pending:['return','К возврату'], returned:['tick','Возвращена'],
  missing:['cross','Не найдено'], 'no-address':['','Не в базе']
};

function manualItemCard(item,session) {
  const {number,match} = item;
  const badges = manualCardState(item,session);
  const section = match && sectionParts(match)?.join('');
  return `<li class="manual-item manual-state-${badges[0]}" data-manual-case="${number}">
    <button class="manual-item-main" type="button" data-action="manual-open" data-number="${number}" ${match ? '' : 'disabled'}>
      <span class="manual-document">${singleIcon('document')}</span>
      <span class="manual-case-copy"><strong>Дело № ${number}</strong>
        <span>${singleIcon('folder')}Папка: ${match ? folderRange(match.folder) : '—'}</span>
        <span>${singleIcon('place')}Адрес: ${match ? section || rackWithSide(match) : '—'}</span>
      </span><span class="manual-card-statuses">${badges.map(badge => {
        const [icon,label] = manualBadge[badge];
        return `<span class="manual-badge manual-${badge}">${icon ? singleIcon(icon) : ''}${label}</span>`;
      }).join('')}</span>
    </button>
    <button class="manual-more" type="button" data-context-case="${number}" aria-expanded="false" aria-label="Действия по делу ${number}">${singleIcon('more')}</button>
  </li>`;
}

function manualList() {
  const session = manualState?.active;
  return `<section class="photo-screen manual-list"><h1 data-screen-heading tabindex="-1">Подборка дел</h1>
    <div class="manual-list-counts"><span>${singleIcon('layers')}<span>Всего дел: <strong>${manualItems(session).length}</strong></span></span>
      <span><span>К обработке: <strong>${manualRemaining(session)}</strong></span></span></div>
    <p data-manual-status role="status"></p>
    <button class="single-action manual-outline" type="button" data-action="manual-search">${singleIcon('add')}Добавить дело</button>
    <ol class="photo-list">${manualItems(session).map(item => manualItemCard(item,session)).join('')}</ol>
    <div class="bottom-action"><div class="bottom-action-inner manual-dock">
      <button class="primary single-action" type="button" data-action="manual-finish" ${manualCanFinish(session) ? '' : 'disabled'}>${singleIcon('circle-check')}Завершить сессию</button>
      <button class="primary single-action" type="button" data-action="manual-navigation" ${session.navigation?.stage==="calculating" ? "disabled" : ""}>${singleIcon('layers')}Пошаговая навигация</button>
    </div></div></section>`;
}

function manualLocation(header) {
  const group = manualItems(manualState.active).filter(item => item.match?.folderId === record.folderId
    && item.status === 'waiting' && !manualAlreadyOut(item.number));
  const options = group.length > 1 ? `<fieldset class="manual-options"><legend>Дела из текущей подборки</legend>${group.map(item =>
    `<label><input type="checkbox" name="manual-pick" value="${item.number}" checked> Дело № ${item.number}</label>`).join('')}</fieldset>` : '';
  const allowed = group.length > 0;
  const action = `<div class="bottom-action"><div class="bottom-action-inner"><button type="button" class="primary single-action" data-action="manual-begin" ${header ? 'data-guided' : ''} ${allowed ? '' : 'disabled'}>
    ${singleIcon('exit')}<span data-pick-label>${group.length > 1 ? 'Забрать дела ('+group.length+')' : 'Забрать дело'}</span></button></div></div>`;
  return singleLocation(record,{header,extra:options + '<p data-manual-status role="status"></p>',action});
}

function manualReturn() {
  const op = manualPending(manualState.active).find(value => value.id === manualOperationId);
  if (!op) return '<section class="photo-screen"><p>Операция уже обработана.</p></section>';
  return singleReturn(op.match,{confirmAction:'manual-confirm-return'});
}

function manualDone() {
  const session = manualSummary;
  const count = status => session.items.filter(item => item.status === status).length;
  const pending = manualState.queue.some(entry => entry.sessionId === session.id && entry.status !== 'synced');
  return `<section class="photo-screen manual-summary has-bottom-action"><article class="success"><b aria-hidden="true">✓</b><h1 data-screen-heading tabindex="-1">Сессия завершена!</h1>
    <p>Все снятые папки возвращены на свои места.</p></article>
    <dl><dt>Всего дел в подборке</dt><dd>${session.items.length}</dd><dt>Дел изъято</dt><dd class="manual-summary-extracted">${count('extracted')}</dd><dt>Не найдено в папке</dt><dd class="manual-summary-missing">${count('missing')}</dd>
    ${count('no-address') ? `<dt>Нет адреса в базе</dt><dd>${count('no-address')}</dd>` : ''}<dt>Папок возвращено</dt><dd>${new Set(session.operations.filter(op => op.status === 'returned').map(op => op.folderId)).size}</dd></dl>
    <p class="manual-sync-status" role="status">${singleIcon('cloud')}${pending ? 'Результаты сохранены. Ожидается синхронизация с сервером.' : 'Результаты синхронизированы.'}</p>
    ${pending ? manualButton('Сохранить копию результатов','manual-export') : ''}
    ${bottomAction('На главный экран','home','home')}</section>`;
}

function manualNotice(message) {
  let node = app.querySelector('[data-manual-status]');
  if (!node) {
    node = document.createElement('p');
    node.setAttribute('role','status');
    app.firstElementChild.prepend(node);
  }
  node.textContent = message;
}

function refreshManual() {
  closeCaseContextMenu();
  if (currentScreen === 'manual-search') {
    if (manualResult) app.querySelector('#preview').innerHTML = manualResultView(manualResult);
    app.querySelector('[data-action=manual-list]').disabled = !manualItems(manualState?.active).length;
  } else {
    const scroll = window.scrollY;
    app.innerHTML = views[currentScreen]();
    window.scrollTo(0,scroll);
  }
  syncHeader();
}

async function saveManual(change, after = refreshManual) {
  if (manualWritePending) return;
  manualWritePending = true;
  const screen = currentScreen;
  try {
    const result = await manualTransaction(change);
    if (currentScreen === screen) after(result);
    else syncHeader();
    void syncManualEvents();
  } catch (error) {
    if (currentScreen === 'manual-return') refreshManual();
    const message = error instanceof DOMException ? 'Не удалось сохранить изменение.' : error.message;
    const alert = document.querySelector('.manual-correction[open] [role=alert]');
    if (alert) alert.textContent = message;
    else manualNotice(message);
  } finally { manualWritePending = false; }
}

function showManualList() {
  render('home',{focus:false});
  render('manual-list');
  if (manualFromCase) app.querySelector(`[data-manual-case="${manualFromCase}"] button`)?.focus();
}

function manualSearchResult(number,match) {
  manualResult = {number,match};
  app.querySelector('#preview').innerHTML = manualResultView(manualResult);
}

function updateManualPick() {
  const count = app.querySelectorAll('[name=manual-pick]:checked').length;
  app.querySelector('[data-action=manual-begin]').disabled = count === 0;
  app.querySelector('[data-pick-label]').textContent = count === 1 ? 'Забрать дело' : 'Забрать дела ('+count+')';
}

// Recheck the version shown in the popover against the latest IndexedDB snapshot.
function manualActionTarget(state,button) {
  const session = state.active;
  const item = session?.items.find(entry => entry.number === Number(button.dataset.number));
  if (!item || session.id !== button.dataset.session || state.sequence !== Number(button.dataset.sequence)
      || !manualCaseActions(item,session).includes(button.dataset.action.slice('manual-'.length))) {
    throw Error('Подборка изменилась. Откройте меню дела снова.');
  }
  return {session,item,op:manualOpenOp(item,session)};
}

function reviseManualResult(state,button,result) {
  const {session,item,op} = manualActionTarget(state,button);
  const {number,status,operationId,match} = item;
  const correction = button.dataset.action === 'manual-correct';
  const pendingCase = op?.cases.find(entry => entry.number === number);
  const previous = pendingCase?.result === 'missing' ? 'missing' : status;
  // Sessions saved before manual.9 have no resultEventId. Old pending marks
  // were stored only in the operation, so link those to its start event.
  const source = item.resultEventId ?? state.journal.findLast(event => event.sessionId === session.id &&
    (pendingCase ? event.operationId === op.id && event.type === 'extraction_started'
      : event.number === number && ['case_extracted','case_not_found','case_extraction_corrected'].includes(event.type)))?.id;
  if (correction) {
    const marker = state.extracted[number];
    if (!['waiting','missing'].includes(result) || !marker || marker.folderId !== match.folderId ||
        marker.at !== item.processedAt) throw Error('Изъятие изменилось. Откройте подборку повторно.');
    delete state.extracted[number];
  }
  if (pendingCase) {
    // Reopening an unselected sibling must not silently add it to the pick.
    if (item.status === 'waiting') op.cases = op.cases.filter(entry => entry.number !== number);
    else pendingCase.result = 'extracted';
  } else {
    item.status = result;
    if (result === 'missing') item.processedAt = new Date().toISOString();
    else {
      delete item.processedAt;
      delete item.operationId;
    }
  }
  const folderStatus = op ? 'pending' : session.operations.some(entry =>
    entry.folderId === match.folderId && entry.status === 'returned') ? 'returned' : 'shelf';
  item.resultEventId = manualEvent(state,session,correction ? 'case_extraction_corrected' : 'case_search_reopened',{
    number,folderId:match.folderId,operationId:op?.id ?? operationId,correctedEventId:source,
    previousStatus:previous,newStatus:item.status,folderStatus,
    reason:correction ? (result === 'waiting' ? 'left_in_folder' : 'not_found') : 'repeat_search'
  });
}

function showManualCorrection(button) {
  const dialog = document.createElement('dialog');
  dialog.className = 'manual-correction';
  dialog.setAttribute('aria-labelledby','correction-title');
  dialog.setAttribute('aria-describedby','correction-case correction-info');
  dialog.innerHTML = `<form>
    <h2 id="correction-title">Исправить результат</h2>
    <p id="correction-case">Дело № ${Number(button.dataset.number)}</p>
    <p id="correction-prompt">Укажите фактическое состояние дела.</p>
    <fieldset aria-labelledby="correction-prompt">
      <label><input type="radio" name="result" value="waiting" required>
        <span><strong>Дело осталось в папке</strong><small>Изъятие подтверждено ошибочно.</small></span></label>
      <label><input type="radio" name="result" value="missing" required>
        <span><strong>Дело не найдено</strong><small>Ошибочно зарегистрировано изъятие.</small></span></label>
    </fieldset>
    <p id="correction-info">${singleIcon('info')}<span>Исправление допускается, если дело фактически не изъято, а папка находится на своём месте.</span></p>
    <p class="notice-error" role="alert"></p>
    <button class="primary single-action" type="submit" disabled>Подтвердить исправление</button>
    <button class="single-action manual-outline" type="button">Отмена</button>
  </form>`;
  const form = dialog.querySelector('form');
  const submit = form.querySelector('[type=submit]');
  form.addEventListener('change',() => { submit.disabled = !form.elements.result.value || manualWritePending; });
  const cancel = form.querySelector('[type=button]');
  cancel.addEventListener('click',() => dialog.close());
  dialog.addEventListener('cancel',event => { if (manualWritePending) event.preventDefault(); });
  dialog.addEventListener('close',() => dialog.remove(),{once:true});
  form.addEventListener('submit',event => {
    event.preventDefault();
    const result = form.elements.result.value;
    if (!dialog.open || !result || manualWritePending) return;
    submit.disabled = cancel.disabled = true;
    form.querySelector('fieldset').disabled = true;
    void saveManual(state => reviseManualResult(state,button,result),() => {
      dialog.close();
      refreshManual();
    }).finally(() => {
      submit.disabled = cancel.disabled = false;
      form.querySelector('fieldset').disabled = false;
    });
  });
  document.body.append(dialog);
  dialog.showModal();
}

function handleManualAction(button) {
  if (manualWritePending) return;
  const action = button.dataset.action;
  const number = Number(button.dataset.number);
  switch (action) {
    case 'manual-navigation': return openGuidance();
    case 'manual-route-settings': {
      const startNodeId=app.querySelector('#route-position').value;
      const blockedIds=[...app.querySelectorAll('[name=closure]:checked')].map(box=>box.value);
      return void saveManual(state=>{
        updateSessionRoute(state,{startNodeId,blockedIds,skippedFolderIds:[]});
      },openGuidance);
    }
    case 'manual-arrived':
      return void saveManual(state=>{
        updateSessionRoute(state,{startNodeId:routeLayer.startNodeId});
      },showManualList);
    case 'manual-choice': return render('manual-choice');
    case 'manual-search':
      manualResult = null;
      return render('manual-search');
    case 'manual-list': return showManualList();
    case 'manual-add': {
      const result = manualResult;
      if (result?.match) void saveManual(state => addManualItem(state,result));
      return;
    }
    case 'manual-open': {
      const item = manualItem(number);
      if (!item?.match) return;
      manualFromCase = number;
      const pending = manualOpenOp(item);
      record = item.match;
      manualOperationId = pending?.id;
      return render(pending ? 'manual-return' : 'manual-location',
        {from:`[data-manual-case="${number}"] button`});
    }
    case 'manual-begin': {
      const number = record.number;
      const boxes = [...app.querySelectorAll('[name=manual-pick]')];
      const numbers = boxes.length ? boxes.filter(box => box.checked).map(box => Number(box.value)) : [number];
      return void saveManual(state => {
        const id=beginManualOperation(state,number,numbers);
        state.active.operations.find(op=>op.id===id).guided=button.hasAttribute('data-guided');
        return id;
      }, id => {
        manualOperationId = id;
        render('manual-return');
      });
    }
    case 'manual-confirm-return': {
      const id = manualOperationId;
      return void saveManual(state => finishManualOperation(state,id), () => {
        if (manualState.active.operations.find(op=>op.id===id)?.guided) return openGuidance();
        showManualList();
        manualNotice('Папка возвращена.');
      });
    }
    case 'manual-export': {
      const session = manualSummary;
      const events = manualState.journal.filter(event => event.sessionId === session.id);
      const url = URL.createObjectURL(new Blob([JSON.stringify({session,events},null,2)],{type:'application/json'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'warehouse-session-' + session.id + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url),1000);
      return;
    }
    case 'manual-retry':
      return void saveManual(state => reviseManualResult(state,button,'waiting'));
    case 'manual-correct':
      return showManualCorrection(button);
    case 'manual-cancel':
      if (!confirm('Подтвердите, что папка на полке, а ни одно дело из этой операции не изъято.')) return;
      return void saveManual(state => {
        const {session,op} = manualActionTarget(state,button);
        if (!op) throw Error('Операция уже обработана.');
        op.status = 'cancelled';
        op.cancelledAt = new Date().toISOString();
        for (const entry of op.cases) {
          const current = session.items.find(value => value.number === entry.number);
          current.status = 'waiting';
          delete current.operationId;
          delete current.resultEventId;
        }
        manualEvent(state,session,'extraction_cancelled',{operationId:op.id,folderId:op.folderId});
      });
    case 'manual-remove':
    case 'manual-missing': {
      const item = manualItem(number);
      if (action === 'manual-missing' && item?.status === 'waiting' && !manualOpenOp(item) && !confirm('Подтвердите, что дело не найдено и папку не снимали.')) return;
      return void saveManual(state => {
        const {session,item:current,op} = manualActionTarget(state,button);
        if (action === 'manual-missing' && op) {
          const entry = op.cases.find(value => value.number === number);
          if (entry) entry.result = 'missing';
          else op.cases.push({number,result:'missing'});
          current.resultEventId = manualEvent(state,session,'case_missing_marked',{number,folderId:op.folderId,operationId:op.id});
          return;
        }
        if (action === 'manual-remove') {
          session.items = session.items.filter(value => value.number !== number);
          manualEvent(state,session,'case_removed',{number,folderId:current.match?.folderId});
        } else {
          current.status = 'missing';
          current.processedAt = new Date().toISOString();
          current.resultEventId = manualEvent(state,session,'case_not_found',{number,folderId:current.match.folderId});
        }
      });
    }
    case 'manual-finish':
      return void saveManual(state => {
        if (!manualCanFinish(state.active)) throw Error('Обработайте оставшиеся дела и верните папки.');
        const session = state.active;
        session.completedAt = new Date().toISOString();
        session.status = 'completed';
        manualEvent(state,session,'session_completed');
        state.completed.push(session);
        state.active = null;
        return session;
      },session => { manualSummary = session; render('home',{focus:false}); render('manual-done'); });
  }
}

let manualSyncRunning = false;
async function syncManualEvents() {
  const endpoint = warehousePackage.manualSyncEndpoint;
  if (!endpoint || !navigator.onLine || manualSyncRunning || !manualState) return;
  manualSyncRunning = true;
  try {
    if (navigator.locks) await navigator.locks.request('warehouse-outbox:'+manualKey,() => sendManualQueue(endpoint));
    else await sendManualQueue(endpoint);
    if (currentScreen === 'manual-done') refreshManual();
  } catch { /* The unacknowledged entry remains available for retry. */ }
  finally { manualSyncRunning = false; }
}

async function sendManualQueue(endpoint) {
    // Another tab may already have acknowledged the first queued event.
    await loadManualState();
    while (true) {
      const job = manualState.queue.find(entry => entry.status !== 'synced');
      if (!job) break;
      const event = manualState.journal.find(entry => entry.id === job.eventId);
      let accepted = false;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(),10000);
      try {
        const response = await fetch(endpoint,{method:'POST',credentials:'same-origin',
          headers:{'Content-Type':'application/json','Idempotency-Key':event.id},body:JSON.stringify(event),signal:controller.signal});
        accepted = response.ok && (await response.json()).acknowledged === event.id;
      } catch { /* Leave the event in the outbox for the next attempt. */ }
      finally { clearTimeout(timer); }
      await manualTransaction(state => {
        const entry = state.queue.find(value => value.eventId === event.id);
        if (entry.status === 'synced') return;
        entry.attempts++;
        entry.lastAttemptAt = new Date().toISOString();
        entry.status = accepted ? 'synced' : 'error';
        if (accepted) entry.acknowledgedAt = entry.lastAttemptAt;
      });
      if (!accepted) break;
    }
}
window.addEventListener('online',syncManualEvents);
document.addEventListener('visibilitychange',() => {
  if (!document.hidden) void syncManualEvents();
});
setInterval(() => { if (!document.hidden) void syncManualEvents(); },30000);

function openGuidance() {
  const pending=manualPending(manualState.active)[0];
  showManualList();
  if (pending) {
    manualOperationId=pending.id;
    record=pending.match;
    return render('manual-return');
  }
  render('manual-route');
}

function routeControls(nav) {
  const positions=new Map([[routeLayer.startNodeId,'Старт'],['west','Начало прохода 2'],['east','Начало прохода 3'],
    ['c2-1180','Конец прохода 2'],['c3-1180','Конец прохода 3']]);
  for (const [key,id] of Object.entries(routeLayer.bindings)) {
    const label=key.replace(':',' · ряд ');
    positions.set(id,positions.has(id)?positions.get(id)+' / '+label:label);
  }
  const closures=new Map([['west-c2-792','Вход в проход 2'],['east-c3-825','Вход в проход 3'],
    ['east-exit','Вход к 05Б справа'],['south-1460-south-1380','К стеллажам 13–15'],
    ...routeLayer.aisles.map(a=>[a.id,a.accessibleRackSides.join(' / ')+' ('+a.id+')'])]);
  return `<details class="walk-settings"><summary>Я в другом месте или проход закрыт</summary>
    <label>Откуда продолжить<select id="route-position">${[...positions].map(([id,label])=>
      `<option value="${id}" ${id===nav.startNodeId?'selected':''}>${label}</option>`).join('')}</select></label>
    <fieldset><legend>Закрытые проходы</legend>${[...closures].map(([id,label])=>
      `<label><input type="checkbox" name="closure" value="${id}" ${nav.blockedIds?.includes(id)?'checked':''}> ${label}</label>`).join('')}</fieldset>
    ${manualButton('Пересчитать маршрут','manual-route-settings')}</details>`;
}

function walkMap(nav,stop) {
  const points=nav.segments.slice(0,stop?.segmentEnd ?? nav.segments.length).flatMap(s=>s.geometry);
  const target=routeLayer.nodes.find(n=>n.id===(stop?.accessNodeId ?? nav.finishNodeId));
  const coords=points.map(([x,y])=>[x*1930,y*1320].join(',')).join(' ');
  const path=`<svg class="walk-line" viewBox="0 0 1930 1320" aria-label="Путь к цели">
    <polyline points="${coords}" stroke="white" stroke-width="16"/>
    <polyline points="${coords}" stroke="#005bcc" stroke-width="9"/>
    <circle cx="${target.x*1930}" cy="${target.y*1320}" r="12" fill="#005bcc" stroke="white" stroke-width="4"/></svg>`;
  if (stop) return warehouseMap(record).replace('<span class="pin"',path+'<span class="pin"');
  return `<section class="warehouse-map"><div class="map"><div class="map-layer"><img src="plan.jpg" alt="Возврат к старту">${path}</div></div></section>`;
}

function routeScreen() {
  const session=manualState.active;
  const nav=session.navigation;
  const title=label=>`<h1 data-screen-heading tabindex="-1">${label}</h1>`;
  const panel=body=>`<section class="photo-screen">${body}</section>`;
  if (!routeLayer || !nav) return panel(title('Схема недоступна')+'Повторите подготовку устройства.'+manualButton('В подборку','manual-list'));
  if (nav.stage==='calculating') return panel(title('Рассчитываем маршрут…'));
  const controls=routeControls(nav);
  if (!warehouseRouting.validateRoute({route:nav,navigationModel:routeLayer,selection:session,catalog}).valid)
    return panel(title('Нужно пересчитать маршрут')+controls+manualButton('В подборку','manual-list'));
  const stop=nav.stops[0];
  const exceptions=[...nav.unroutableCases,...nav.skippedCases];
  const note=exceptions.length?'Требуют проверки: '+exceptions.map(e=>'№ '+singleText(e.number)).join(', '):'';
  if (!stop && nav.startNodeId===nav.finishNodeId)
    return panel(title(note?'Нет доступных остановок':'Вы на старте')+note+controls+manualButton('В подборку','manual-list'));
  const folder=stop?.folders[0];
  if (folder) record=manualItem(folder.cases[0]).match;
  const done=new Set(session.operations.filter(o=>o.status==='returned').map(o=>routeLayer.bindings[o.match.rack.slice(2)+(o.match.side??'')+':'+o.match.row]));
  done.delete(undefined);
  for(const s of nav.stops) done.delete(s.accessNodeId);
  const heading=stop?'Остановка '+(done.size+1)+' из '+(done.size+nav.stops.length):'Возвращение на старт';
  const info=title(heading)+walkMap(nav,stop)+'<p class="walk-note">'+note+'</p>'+controls;
  if (!stop) return panel(info+bottomAction('Я на старте','manual-arrived','home'));
  return manualLocation(info);
}
