'use strict';
// Classic script, Web Worker and Node all run the same deterministic solver.
const warehouseRouting = (() => {
  const EPS = 1e-8;
  const exactLimit = 12;
  const compare = (a,b) => a < b ? -1 : a > b ? 1 : 0;
  function check(ok,code) {
    if (!ok) throw new Error(code);
  }

  function cross(a,b,c) {
    return (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
  }
  function onSegment(a,b,p) {
    return Math.abs(cross(a,b,p)) <= EPS && p.every((v,i) =>
      v >= Math.min(a[i],b[i])-EPS && v <= Math.max(a[i],b[i])+EPS);
  }
  function intersects(a,b,c,d) {
    if (onSegment(a,b,c) || onSegment(a,b,d) || onSegment(c,d,a) || onSegment(c,d,b)) return true;
    return cross(a,b,c)*cross(a,b,d)<0 && cross(c,d,a)*cross(c,d,b)<0;
  }
  function inside(p,polygon) {
    let hit = false;
    for (let i=0,j=polygon.length-1;i<polygon.length;j=i++) {
      const a = polygon[i], b = polygon[j];
      if (onSegment(a,b,p)) return true;
      if ((a[1]>p[1]) !== (b[1]>p[1]) && p[0] < (b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0]) hit = !hit;
    }
    return hit;
  }
  const validPoint = p => Array.isArray(p) && p.length === 2 && p.every(v => Number.isFinite(v) && v >= 0 && v <= 1);
  function indexById(entries,code) {
    check(Array.isArray(entries),code);
    const map = new Map();
    for (const entry of entries) {
      check(typeof entry?.id === 'string' && entry.id.length && !map.has(entry.id),code);
      map.set(entry.id,entry);
    }
    return map;
  }

  function navigationGraph(model,blocked = []) {
    check(model,'MODEL_MISSING');
    const {map,scale,bindings,version} = model;
    check(typeof version === 'string' && version && bindings && typeof bindings === 'object'
      && [map?.width,map?.height,scale?.x,scale?.y].every(v => Number.isFinite(v) && v>0) && scale.unit,'INVALID_MODEL');
    const nodes = indexById(model.nodes,'INVALID_NODE');
    const edges = indexById(model.edges,'INVALID_EDGE');
    const aisles = indexById(model.aisles,'INVALID_AISLE');
    const zones = indexById(model.zones,'INVALID_ZONE');
    check(Array.isArray(blocked),'INVALID_CLOSURES');
    const closed = new Set(blocked);
    const links = new Map(), membership = new Map();
    const point = id => [nodes.get(id).x,nodes.get(id).y];
    check(nodes.has(model.startNodeId),'START_MISSING');
    for (const zone of zones.values()) {
      const p = zone.polygon;
      check(Array.isArray(p) && p.length >= 3 && p.every(validPoint) &&
        Math.abs(p.reduce((sum,v,i) => sum + cross([0,0],v,p[(i+1)%p.length]),0)) > EPS,'INVALID_ZONE');
    }
    const available = id => nodes.get(id)?.available === true && !closed.has(id);
    for (const node of nodes.values()) {
      check(validPoint([node.x,node.y]) && typeof node.available === 'boolean','INVALID_NODE');
      check(!model.zones.some(z => inside(point(node.id),z.polygon)),'BLOCKED_NODE:'+node.id);
      links.set(node.id,[]);
    }
    for (const aisle of aisles.values()) {
      check(nodes.has(aisle.entryNodeId) && Array.isArray(aisle.accessibleRackSides)
        && aisle.accessibleRackSides.length && typeof aisle.available === 'boolean'
        && ['mobile_aisle','service_access'].includes(aisle.type)
        && (aisle.type === 'mobile_aisle') === aisle.requiresOpening && aisle.groupId,'INVALID_AISLE');
    }
    for (const edge of edges.values()) {
      const {id,from,to,type,aisleId,direction} = edge;
      check(nodes.has(from) && nodes.has(to) && from !== to && typeof edge.available === 'boolean'
        && ['both','forward','reverse'].includes(direction) && edge.corridor,'INVALID_EDGE:'+id);
      const aisle = aisles.get(aisleId);
      check(type === 'fixed' ? !aisleId : aisle && aisle.type === type,'INVALID_TYPE:'+id);
      const points = [point(from),...(edge.via ?? []),point(to)];
      check(points.every(validPoint),'INVALID_GEOMETRY:'+id);
      let length = 0, cost = 0;
      for (let i=1;i<points.length;i++) {
        const a = points[i-1], b = points[i];
        const dx = (b[0]-a[0])*map.width, dy = (b[1]-a[1])*map.height;
        length += Math.hypot(dx,dy);
        cost += Math.hypot(dx*scale.x,dy*scale.y);
        for (const zone of model.zones) {
          const p = zone.polygon;
          check(!p.some((v,j) => intersects(a,b,v,p[(j+1)%p.length])),'BLOCKED_EDGE:'+id+':'+zone.id);
        }
      }
      check(Number.isFinite(edge.length) && length>0 && Math.abs(length-edge.length)<.001,'INVALID_LENGTH:'+id);
      if (aisle) {
        for (const n of [from,to]) if (n !== aisle.entryNodeId) {
          check(!membership.has(n) || membership.get(n) === aisleId,'AISLE_TRANSIT:'+n);
          membership.set(n,aisleId);
        }
      }
      if (!edge.available || !available(from) || !available(to) || closed.has(id)
          || (aisle && (!aisle.available || closed.has(aisleId)))) continue;
      const factor = edge.costFactor ?? 1;
      check(Number.isFinite(factor) && factor >= 1,'INVALID_FACTOR');
      cost *= factor;
      function connect(a,b,geometry) {
        links.get(a).push({edgeId:id,from:a,to:b,geometry,distance:cost,corridor:edge.corridor,type,aisleId,
          enter:!!aisle && a === aisle.entryNodeId,leave:!!aisle && b === aisle.entryNodeId});
      }
      if (direction !== 'reverse') connect(from,to,points);
      if (direction !== 'forward') connect(to,from,points.slice().reverse());
    }
    for (const {from,to,type} of edges.values()) {
      if (type === 'fixed') check(!membership.has(from) && !membership.has(to),'AISLE_TRANSIT');
    }
    for (const aisle of aisles.values()) {
      check(!membership.has(aisle.entryNodeId),'INVALID_ENTRY');
      check([...edges.values()].some(e => e.aisleId===aisle.id &&
        (e.from===aisle.entryNodeId || e.to===aisle.entryNodeId)),'DISCONNECTED_ENTRY');
    }
    for (const [key,id] of Object.entries(bindings)) {
      const [face,row] = key.split(':');
      const aisle = aisles.get(membership.get(id));
      check(nodes.get(id)?.type === 'service_access' && key===face+':'+row && /^[1-9]\d*$/.test(row) &&
        (!aisle || aisle.accessibleRackSides.includes(face)),'INVALID_BINDING:'+key);
    }
    for (const list of links.values()) list.sort((a,b) => compare(a.edgeId,b.edgeId));
    return {nodes,edges,links,aisles,membership,available,point};
  }

  // Lexicographic cost: distance first, then aisle entries. Edge order breaks ties.
  function better(a,b) {
    return !b || a.distance < b.distance-EPS ||
      (Math.abs(a.distance-b.distance)<=EPS && a.entries < b.entries);
  }
  function shortestPaths(graph,source) {
    if (!graph.available(source)) return new Map();
    const labels = new Map([[source,{distance:0,entries:0,segments:[]}]]);
    const todo = new Set([source]);
    while (todo.size) {
      let node;
      for (const id of todo) if (better(labels.get(id),labels.get(node))) node=id;
      todo.delete(node);
      const prev = labels.get(node);
      for (const arc of graph.links.get(node)) {
        const next = {distance:prev.distance+arc.distance,entries:prev.entries+Number(arc.enter)};
        if (better(next,labels.get(arc.to))) {
          labels.set(arc.to,{...next,segments:prev.segments.concat(arc)});
          todo.add(arc.to);
        }
      }
    }
    return labels;
  }
  const sumCost = (a,b) => ({distance:a.distance+b.distance, entries:a.entries+b.entries});
  function optimize(ids,start,finish,path) {
    function score(order) {
      let previous = start, cost = {distance:0,entries:0};
      for (const id of [...order,finish]) {
        const leg = path(previous,id);
        if (!leg) return {distance:Infinity,entries:Infinity};
        cost = sumCost(cost,leg);
        previous = id;
      }
      return cost;
    }
    const n = ids.length;
    const original = score(ids);
    if (!n) return {order:[],cost:original,original,algorithm:'empty'};
    const keys = ids.slice().sort(compare);
    if (n<=exactLimit) {
      const table = new Array((1<<n)*n);
      for (let i=0;i<n;i++) {
        const leg = path(start,keys[i]);
        if (leg) table[(1<<i)*n+i] = {distance:leg.distance,entries:leg.entries,prev:-1};
      }
      const full = (1<<n)-1;
      for (let mask=1;mask<full;mask++) {
        for (let i=0;i<n;i++) {
          const current = table[mask*n+i];
          if (!current) continue;
          for (let j=0;j<n;j++) {
            if (mask & (1<<j)) continue;
            const leg = path(keys[i],keys[j]);
            if (!leg) continue;
            const index = (mask | (1<<j))*n+j;
            const cost = sumCost(current,leg);
            if (better(cost,table[index])) table[index] = {...cost,prev:i};
          }
        }
      }
      let cost, tail;
      for (let i=0;i<n;i++) {
        const partial = table[full*n+i], leg = path(keys[i],finish);
        if (!partial || !leg) continue;
        const candidate = sumCost(partial,leg);
        if (better(candidate,cost)) { cost=candidate; tail=i; }
      }
      check(cost,'NO_COMPLETE_PATH');
      const order = [];
      for (let mask=full;mask;) {
        order.push(keys[tail]);
        const prev = table[mask*n+tail].prev;
        mask ^= 1<<tail;
        tail=prev;
      }
      return {order:order.reverse(),cost,original,algorithm:'held_karp'};
    }
    const unused = new Set(keys);
    let at = start;
    let order = [];
    while (unused.size) {
      let best, next;
      for (const id of unused) {
        const leg=path(at,id);
        if (leg && better(leg,best)) {best=leg;next=id;}
      }
      if (!next) break;
      order.push(next);
      unused.delete(next);
      at=next;
    }
    let cost = unused.size ? {distance:Infinity,entries:Infinity} : score(order);
    if (better(original,cost)) {order=ids.slice();cost=original;}
    check(Number.isFinite(cost.distance),'NO_COMPLETE_PATH');
    // Re-evaluate the reversed portion too: directed edges need not be symmetric.
    for (let pass=0;pass<n;pass++) {
      let changed = false;
      for (let i=0;i<n-1;i++) for (let j=i+1;j<n;j++) {
        const proposal = [...order.slice(0,i),...order.slice(i,j+1).reverse(),...order.slice(j+1)];
        const next = score(proposal);
        if (better(next,cost)) { cost=next; order=proposal; changed=true; }
      }
      if (!changed) break;
    }
    return {order,cost,original,algorithm:'nearest_2opt'};
  }

  function groupCases(selection,catalog,model,graph,skipped,lookup) {
    const seen = new Set(), groups = new Map(), excluded = [], warnings = [], deferred = [];
    let remaining = 0;
    for (const item of selection.items) {
      const {number,status} = item;
      if (seen.has(number)) {warnings.push({number,code:'DUPLICATE_CASE'});continue;}
      seen.add(number);
      if (['extracted','missing'].includes(status)) continue;
      remaining++;
      const omit = code => excluded.push({number,code});
      if (status !== 'waiting') {omit('UNKNOWN_STATE');continue;}
      const match = catalog ? lookup(catalog,number) : item.match;
      if (!match) {omit('ADDRESS_MISSING');continue;}
      if (catalog && item.match && (match.folderId !== item.match.folderId || match.place !== item.match.place)) {
        omit('CATALOG_CHANGED'); continue;
      }
      const {rack,side,row,tier,position,folderId} = match;
      if (!/^С-\d{2}$/.test(rack) || ![null,'А','Б'].includes(side) ||
          ![row,tier,position].every(n => Number.isSafeInteger(n) && n>0)) {omit('ADDRESS_INVALID');continue;}
      const face = rack.slice(2)+(side ?? '');
      const access = model.bindings[face+':'+row];
      if (!access || !graph.nodes.has(access)) {omit('ACCESS_UNCONFIRMED');continue;}
      const id = folderId || JSON.stringify([rack,side,row,tier,position]);
      if (skipped.has(id)) {deferred.push({number,folderId:id});continue;}
      if (!groups.has(id)) groups.set(id,{folderId:id,face,section:face+row+tier,row,tier,position,
        rangeStart:match.from ?? (match.numbers ? null : match.number) ?? null,
        rangeEnd:match.to ?? (match.numbers ? null : match.number) ?? null,
        accessNodeId:access,aisleId:graph.membership.get(access) ?? null,cases:[]});
      const folder = groups.get(id);
      check(folder.face===face && folder.row===row && folder.tier===tier && folder.position===position,'AMBIGUOUS_FOLDER');
      folder.cases.push(number);
    }
    return {folders:[...groups.values()],excluded,warnings,deferred,remaining};
  }

  function itinerary(order,start,finish,path,byNode) {
    const segments = [], stops = [], corridors = [], visits = [];
    let at = start, distance = 0;
    for (const [i,id] of [...order,finish].entries()) {
      const leg = path(at,id);
      if (!leg) return null;
      for (const arc of leg.segments) {
        segments.push(arc);
        distance += arc.distance;
        if (corridors.at(-1)!==arc.corridor) corridors.push(arc.corridor);
      }
      if (i<order.length) {
        const folders = byNode.get(id);
        const aisleId = folders[0].aisleId;
        const stop = {order:i+1,accessNodeId:id,aisleId,folders,segmentEnd:segments.length};
        stops.push(stop);
        if (!visits.length || !aisleId || visits.at(-1).aisleId !== aisleId || leg.segments.some(s => s.enter || s.leave)) {
          visits.push({aisleId,stops:[]});
        }
        visits.at(-1).stops.push(i+1);
      }
      at=id;
    }
    return {segments,stops,corridors,visits,totalDistance:distance,
      openings:segments.filter(edge => edge.enter && edge.type === 'mobile_aisle').length};
  }

  function compute(options) {
    const {selection,catalog,navigationModel:model,currentRoute:prior,blockedIds=[],lookup=catalogLookup} = options;
    check(selection && Array.isArray(selection.items),'SELECTION_MISSING');
    check(!prior || prior.sessionId === selection.id,'SESSION_CHANGED');
    const graph = navigationGraph(model,blockedIds);
    for (const key of blockedIds) check(graph.nodes.has(key) || graph.edges.has(key) || graph.aisles.has(key),'UNKNOWN_CLOSURE:'+key);
    const start = options.startNodeId ?? prior?.lastConfirmedNodeId ?? model.startNodeId;
    const finish = options.finishNodeId ?? prior?.finishNodeId ?? model.startNodeId;
    check(graph.available(start),'START_UNAVAILABLE');
    check(graph.available(finish),'FINISH_UNAVAILABLE');
    const skipped = [...new Set(options.skippedFolderIds ?? prior?.skippedFolderIds ?? [])];
    const pending = (selection.operations ?? []).filter(op => op.status === 'pending');
    const output = {
      sessionId:selection.id,routeId:prior?.routeId ?? 'route-'+selection.id,revision:(prior?.revision ?? 0)+1,
      navigationVersion:model.version,catalogRevision:catalog?.revision ?? options.catalogRevision ?? null,
      startNodeId:start,finishNodeId:finish,lastConfirmedNodeId:prior?.lastConfirmedNodeId ?? null,
      positionSource:options.startNodeId ? 'provided' : prior?.lastConfirmedNodeId ? 'last_confirmed' : 'start',
      skippedFolderIds:skipped,blockedIds,distanceUnit:model.scale.unit,needsRecalculation:false,
      stops:[],segments:[],visits:[],corridors:[],unroutableCases:[],warnings:[],skippedCases:[],
      summary:{cases:0,folders:0,stops:0,visits:0,openings:0},totalDistance:null,originalDistance:null
    };
    if (pending.length) return {...output,stage:'return_required',needsRecalculation:true,
      requiredReturns:pending.map(op => ({operationId:op.id,folderId:op.folderId,numbers:op.cases.map(entry=>entry.number)}))};
    const grouped = groupCases(selection,catalog,model,graph,new Set(skipped),lookup);
    const {excluded,warnings,deferred,remaining} = grouped;
    const rows = new Map();
    const path = (from,to) => {
      if (!rows.has(from)) rows.set(from,shortestPaths(graph,from));
      return rows.get(from).get(to);
    };
    const byNode = new Map();
    const availableFolders = [];
    for (const folder of grouped.folders) {
      const key = folder.accessNodeId;
      if (!graph.available(key) || !path(start,key) || !path(key,finish)) {
        for (const number of folder.cases) excluded.push({number,code:'UNREACHABLE',folderId:folder.folderId});
        continue;
      }
      if (!byNode.has(key)) byNode.set(key,[]);
      byNode.get(key).push(folder);
      availableFolders.push(folder);
    }
    for (const folders of byNode.values()) folders.sort((a,b) =>
      compare(a.face,b.face) || a.row-b.row || a.tier-b.tier || a.position-b.position || compare(a.folderId,b.folderId));
    const ids = [...byNode.keys()];
    // Baseline keeps folder order, including a return to a node after other work.
    let previous;
    const baseline = availableFolders.map(f=>f.accessNodeId).filter(id => {
      const changed = id!==previous;
      previous=id;
      return changed;
    });
    const optimized = optimize(ids,start,finish,path);
    const trip = itinerary(optimized.order,start,finish,path,byNode);
    check(trip,'NO_FINISH_PATH');
    const original = itinerary(baseline,start,finish,path,byNode);
    if (!original) warnings.push({code:'ORIGINAL_UNREACHABLE'});
    const summary = {cases:availableFolders.reduce((n,f)=>n+f.cases.length,0),folders:availableFolders.length,
      stops:ids.length,visits:trip.visits.length,openings:trip.openings,remaining};
    const stage = ids.length ? (excluded.length || deferred.length ? 'partial' : 'collect') :
      excluded.length ? 'unavailable' : deferred.length ? 'deferred' : start!==finish ? 'return_to_start' : 'empty';
    return {...output,...trip,stage,summary,algorithm:optimized.algorithm,exact:ids.length<=exactLimit,
      originalDistance:original?.totalDistance ?? null,originalOrder:baseline,
      originalOpenings:original?.openings ?? null,unroutableCases:excluded,warnings,skippedCases:deferred};
  }

  function buildRoute(options={}) {
    try {return compute(options);}
    catch (error) {
      const selection = options.selection;
      const code = error.message || 'INVALID_MODEL';
      const pending = (selection?.operations ?? []).filter(op=>op.status==='pending');
      return {sessionId:selection?.id,routeId:options.currentRoute?.routeId ?? 'route-'+selection?.id,
        revision:(options.currentRoute?.revision ?? 0)+1,navigationVersion:options.navigationModel?.version,
        finishNodeId:options.finishNodeId ?? options.currentRoute?.finishNodeId ?? options.navigationModel?.startNodeId,
        lastConfirmedNodeId:options.currentRoute?.lastConfirmedNodeId ?? null,
        skippedFolderIds:options.skippedFolderIds ?? options.currentRoute?.skippedFolderIds ?? [],
        stage:pending.length?'return_required':'error',needsRecalculation:true,error:code,
        blockedIds:options.blockedIds ?? options.currentRoute?.blockedIds ?? [],
        requiredReturns:pending.map(op=>({operationId:op.id,folderId:op.folderId,numbers:op.cases.map(entry=>entry.number)})),
        stops:[],segments:[],visits:[],corridors:[],totalDistance:null,originalDistance:null,
        unroutableCases:(selection?.items ?? []).filter(item=>item.status==='waiting').map(item=>({number:item.number,code}))};
    }
  }

  function recalculateRoute(options) {
    const {currentRoute,currentSelection,currentPositionNodeId} = options;
    return buildRoute({...options,selection:currentSelection,startNodeId:currentPositionNodeId,
      finishNodeId:currentRoute?.finishNodeId,blockedIds:options.blockedIds ?? currentRoute?.blockedIds});
  }

  function validateRoute({route,navigationModel:model,selection,catalog,lookup=catalogLookup}) {
    try {
      check(route && !route.error && route.sessionId===selection.id && route.navigationVersion===model.version,'STALE_ROUTE');
      const graph = navigationGraph(model,route.blockedIds);
      check(catalog?.revision == null || route.catalogRevision===catalog.revision,'STALE_CATALOG');
      const pending = (selection.operations ?? []).filter(op=>op.status==='pending');
      if (pending.length) {
        check(route.stage==='return_required' && !route.stops.length && !route.segments.length,'RETURN_REQUIRED');
        check(JSON.stringify(route.requiredReturns)===JSON.stringify(pending.map(op=>({
          operationId:op.id,folderId:op.folderId,numbers:op.cases.map(entry=>entry.number)
        }))),'INVALID_RETURN');
        return {valid:true,errors:[]};
      }
      check(graph.available(route.startNodeId) && graph.available(route.finishNodeId),'INVALID_TERMINALS');
      const expected = groupCases(selection,catalog,model,graph,new Set(route.skippedFolderIds),lookup);
      const picked = new Set(), nodes = new Set();
      let cursor=route.startNodeId, distance=0, step=0;
      function follow(end) {
        check(Number.isInteger(end) && end>=step && end<=route.segments.length,'BAD_OFFSET');
        while (step<end) {
          const leg = route.segments[step++];
          const arc = graph.links.get(cursor).find(edge=>edge.edgeId===leg.edgeId && edge.to===leg.to);
          check(arc && leg.from===cursor && arc.aisleId===leg.aisleId && arc.type===leg.type &&
            arc.corridor===leg.corridor && arc.enter===leg.enter && arc.leave===leg.leave && Math.abs(arc.distance-leg.distance)<EPS &&
            JSON.stringify(leg.geometry)===JSON.stringify(arc.geometry),'INVALID_SEGMENT');
          distance+=arc.distance;
          cursor=arc.to;
        }
      }
      for (const [i,stop] of route.stops.entries()) {
        follow(stop.segmentEnd);
        check(stop.order===i+1 && cursor===stop.accessNodeId && !nodes.has(cursor) && stop.folders.length,'BAD_STOP');
        nodes.add(cursor);
        for (const folder of stop.folders) {
          check(!picked.has(folder.folderId),'DUPLICATE_FOLDER');
          const source=expected.folders.find(f=>f.folderId===folder.folderId);
          check(source && source.accessNodeId===cursor && source.aisleId===stop.aisleId &&
            JSON.stringify(source)===JSON.stringify(folder),'INVALID_PICK');
          picked.add(folder.folderId);
        }
      }
      follow(route.segments.length);
      check(cursor===route.finishNodeId && Math.abs(distance-route.totalDistance)<EPS,'BAD_FINISH');
      for (const folder of expected.folders) if (!picked.has(folder.folderId)) {
        check(route.unroutableCases.some(e=>e.folderId===folder.folderId) &&
          (!shortestPaths(graph,route.startNodeId).has(folder.accessNodeId) ||
            !shortestPaths(graph,folder.accessNodeId).has(route.finishNodeId)),'SILENT_EXCLUSION');
      }
      check(expected.excluded.every(item => route.unroutableCases.some(e=>e.number===item.number && e.code===item.code)) &&
        JSON.stringify(expected.deferred)===JSON.stringify(route.skippedCases),'SILENT_EXCLUSION');
      const pickedCases=route.stops.flatMap(s=>s.folders.flatMap(f=>f.cases));
      const accounted=[...pickedCases,...route.skippedCases.map(e=>e.number),...route.unroutableCases.map(e=>e.number)];
      check(new Set(accounted).size===expected.remaining && accounted.length===expected.remaining &&
        route.summary.folders===picked.size && route.summary.cases===pickedCases.length && route.summary.stops===nodes.size,
        'INCONSISTENT_COUNTS');
      return {valid:true,errors:[]};
    } catch (e) {return {valid:false,errors:[e.message]};}
  }
  function catalogLookup(catalog,number) {
    const config = typeof warehousePackage === 'undefined' ? require('./package-config.js') : warehousePackage;
    return config.lookup(catalog,number);
  }
  return {navigationGraph,shortestPaths,buildRoute,recalculateRoute,validateRoute,exactLimit};
})();

if (typeof module !== 'undefined') module.exports=warehouseRouting;
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  importScripts('package-config.js');
  self.onmessage = ({data}) => self.postMessage(warehouseRouting.buildRoute(data));
}
