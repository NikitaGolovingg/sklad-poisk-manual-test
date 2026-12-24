'use strict';
// Derived projection only. Never append navigation to the business outbox.
let routeLayer;
let routeJob;

function routeParameters(session,previous,controls={}) {
  const {operations,items,id} = session;
  const selection = {id,items:items.map(({number,status,match}) => ({number,status,match})),
    operations:operations.filter(op=>op.status==='pending')};
  const prior = previous && {
    routeId:previous.routeId,sessionId:id,revision:previous.revision,
    finishNodeId:previous.finishNodeId,lastConfirmedNodeId:previous.lastConfirmedNodeId,
    skippedFolderIds:previous.skippedFolderIds
  };
  return {selection,catalog,navigationModel:routeLayer,currentRoute:prior,
    startNodeId:controls.startNodeId,blockedIds:controls.blockedIds ?? previous?.blockedIds ?? [],
    skippedFolderIds:controls.skippedFolderIds ?? previous?.skippedFolderIds ?? []};
}

function updateSessionRoute(state,controls={}) {
  const session = state.active;
  const previous = session.navigation;
  const events = state.journal;
  let confirmed = previous?.lastConfirmedNodeId ?? null;
  let lastOperation = previous?.lastConfirmedOperationId;
  // Only a completed physical return provides evidence of the employee's position.
  for (let i=events.length-1;i>=0 && events[i].sequence>(previous?.sourceSequence ?? 0);i--) {
    if (events[i].sessionId===session.id && events[i].type==='folder_return_confirmed') {
      lastOperation = events[i].operationId;
      break;
    }
  }
  if (lastOperation && routeLayer) {
    const op = session.operations.find(entry=>entry.id===lastOperation);
    const match = op?.match;
    if (match) confirmed=routeLayer.bindings[match.rack.slice(2)+(match.side ?? '')+':'+match.row] ?? null;
  }
  const input = routeParameters(session,previous,controls);
  if (input.currentRoute) input.currentRoute.lastConfirmedNodeId=confirmed;
  const meta = {sourceSequence:state.sequence,catalogRevision:catalog?.revision,lastConfirmedOperationId:lastOperation,
    lastConfirmedNodeId:confirmed,modelId:routeLayer?.version};
  const large = manualRemaining(session)>warehouseRouting.exactLimit && !manualPending(session).length && routeLayer;
  session.navigation = large ? {
    ...meta,sessionId:session.id,routeId:previous?.routeId ?? 'route-'+session.id,
    navigationVersion:routeLayer.version,revision:(previous?.revision ?? 0)+1,
    finishNodeId:previous?.finishNodeId ?? routeLayer.startNodeId,
    startNodeId:controls.startNodeId ?? confirmed ?? routeLayer.startNodeId,stage:'calculating',
    needsRecalculation:true,token:crypto.randomUUID(),skippedFolderIds:input.skippedFolderIds,
    blockedIds:input.blockedIds,stops:[],segments:[]
  } : {...warehouseRouting.buildRoute(input),...meta};
}

function scheduleWarehouseRoute(session) {
  const nav = session?.navigation;
  if (routeJob && routeJob.token !== nav?.token) {
    routeJob.worker?.terminate();
    routeJob=null;
  }
  if (nav?.stage!=='calculating' || routeJob) return;
  const token=nav.token;
  async function commit(route) {
    if (routeJob?.token!==token) return;
    routeJob.worker?.terminate();
    routeJob=null;
    try {
      await manualTransaction(state => {
        const saved=state.active?.navigation;
        if (saved?.token!==token || state.active.id!==session.id) return;
        const {sourceSequence,lastConfirmedOperationId,lastConfirmedNodeId,catalogRevision,modelId} = saved;
        state.active.navigation = {...route,sourceSequence,lastConfirmedOperationId,lastConfirmedNodeId,catalogRevision,modelId};
      });
      if (currentScreen==='manual-list') refreshManual();
      if (currentScreen==='manual-route') openGuidance();
    } catch { /* The persisted dirty flag triggers recovery on the next launch. */ }
  }
  routeJob={token,worker:null};
  const failed = () => void commit({...nav,token:null,stage:'error',error:'WORKER_FAILED',needsRecalculation:true});
  try {
    const worker = new Worker('warehouse-route.js');
    routeJob.worker=worker;
    const args=routeParameters(session,nav,{startNodeId:nav.startNodeId});
    args.currentRoute.revision=nav.revision-1;
    worker.onmessage = event => void commit(event.data);
    worker.onerror = worker.onmessageerror = failed;
    worker.postMessage(args);
  } catch {
    // No application operation depends on the availability of a background worker.
    failed();
  }
}

async function initializeWarehouseRoute() {
  try {
    const asset = new URL('warehouse-navigation.json',location.href);
    const saved = await caches.match(asset,{cacheName:warehousePackage.cacheName});
    if (!saved) throw Error('MODEL_MISSING');
    const model = await saved.json();
    if (model.map.sha256 !== warehousePackage.mapHash) throw Error('MAP_MISMATCH');
    warehouseRouting.navigationGraph(model);
    routeLayer=model;
  } catch { routeLayer=null; }
  if (!manualState?.active || manualStorageError) return;
  try {
    await manualTransaction(state => {
      const session=state.active;
      if (!session) return;
      const nav=session.navigation;
      if (!nav || !routeLayer || nav.needsRecalculation || nav.navigationVersion!==routeLayer.version ||
          nav.catalogRevision!==catalog?.revision || nav.sourceSequence!==state.sequence) updateSessionRoute(state);
    });
  } catch { /* The existing manual session remains the source of truth. */ }
}

// Recalculate without creating a business event.
function changeWarehouseRoute(options={}) {
  const id=manualState?.active?.id;
  return manualTransaction(state => {
    if (!id || state.active?.id!==id) throw Error('Нет активной подборки.');
    updateSessionRoute(state,options);
    return state.active.navigation;
  });
}
