'use strict';
const get = id=>document.getElementById(id);
const canvas = get('map');
const ctx = canvas.getContext('2d');
const plan = new Image();
const samples = {
  'Одна папка':'07Б14:2 07Б14:2 07Б14:2',
  'Соседние стороны':'07Б14:2 08А44:1 07Б14:3 08А24:1',
  'Две группы':'03А34:1 08А24:1 01А11:1 0614:1 04Б34:1 11Б34:1',
  'Десять точек':'03А34 0614 01А11 07А31 04Б34 11Б34 03Б33 10Б44 08А24 02Б31',
  'Крупная подборка':'0614 0624 0634 0644 07Б14 07Б24 07Б34 07Б44 08Б14 09Б21 10Б13 11Б12 02А11 01А31 05А12 04Б34',
  'Сверка адресов':'1314 1423 1511 05Б11 09Б34 01А13'
};
let layer, result, worker;
const colors = {fixed:'#00775c',mobile_aisle:'#e67c04',service_access:'#138367'};
const format = value => value == null ? '—' : value.toFixed(1);
function draw() {
  const {width,height}=layer.map;
  const [x,y,w,h]=get('zoom').checked ? [538,601,1250,689] : [0,0,width,height];
  canvas.width=w*2;
  canvas.height=h*2;
  ctx.scale(2,2);
  ctx.translate(-x,-y);
  ctx.drawImage(plan,0,0,width,height);
  const point=xy=>[xy[0]*width,xy[1]*height];
  const points=new Map(layer.nodes.map(n=>[n.id,point([n.x,n.y])]));
  function line(points,color,thickness) {
    ctx.beginPath();
    for (const pos of points) ctx.lineTo(...pos);
    ctx.strokeStyle=color;
    ctx.lineWidth=thickness;
    ctx.stroke();
  }
  function dot(id,size,color) {
    ctx.beginPath();
    ctx.arc(...points.get(id),size,0,2*Math.PI);
    ctx.fillStyle=color;
    ctx.fill();
    ctx.strokeStyle='white';ctx.lineWidth=1.5;ctx.stroke();
  }
  if (get('zones').checked) for (const area of layer.zones) {
    const polygon=area.polygon.map(point);
    line([...polygon,polygon[0]],'#ad161688',1);
    ctx.fillStyle=area.type==='blocked'?'#ff16165e':'#8c172722';ctx.fill();
  }
  if (get('network').checked) {
    for (const edge of layer.edges) {
      const unavailable = !edge.available || edge.aisleId===get('closed').value;
      line([points.get(edge.from),...(edge.via ?? []).map(point),points.get(edge.to)],unavailable?'#7b8490':colors[edge.type],5);
    }
    for (const n of layer.nodes) dot(n.id,4,'#23684b');
  }
  if (get('route').checked && result) {
    for (const arc of result.segments) line(arc.geometry.map(point),'#0065eb',3);
    for (const stop of result.stops) {
      const id=stop.accessNodeId;
      dot(id,12,'#004bbb');
      ctx.fillStyle='white';ctx.font='bold 14px system-ui';ctx.textAlign='center';
      ctx.fillText(stop.order,...[points.get(id)[0],points.get(id)[1]+5]);
    }
  }
  dot(layer.startNodeId,16,'#052854');
  if (result?.startNodeId && result.startNodeId!==layer.startNodeId && points.has(result.startNodeId))
    dot(result.startNodeId,7,'#102b5b');
}
function calculate() {
  const inputs=get('cases').value.trim().split(/[\s,;]+/).filter(Boolean);
  const selection={id:'demo',operations:[],items:inputs.map((value,i)=>{
    const parts=/^(\d{2})([АБ]?)([1-9])([1-9])(?::([1-9]\d*))?$/.exec(value);
    const match=parts && {rack:'С-'+parts[1],side:parts[2] || null,row:+parts[3],tier:+parts[4],
      position:Number(parts[5]||1),folderId:parts[1]+parts[2]+parts[3]+parts[4]+':'+(parts[5]||1)};
    return {number:90000+i,status:'waiting',match};
  })};
  const skip=get('skip');
  const previous=skip.value;
  const folders=new Set(selection.items.filter(entry=>entry.match).map(entry=>entry.match.folderId));
  skip.replaceChildren(new Option('Обработать все',''));
  for (const id of folders) skip.add(new Option(id,id));
  if (folders.has(previous)) skip.value=previous;
  const options={selection,navigationModel:layer,startNodeId:get('origin').value,
    skippedFolderIds:skip.value?[skip.value]:[],
    blockedIds:get('closed').value ? [get('closed').value] : []};
  worker?.terminate();
  worker=new Worker('warehouse-route.js');
  const begin=performance.now();
  get('warnings').textContent='Расчёт…';
  worker.onerror=()=>{get('warnings').textContent='Не удалось запустить вычисление.';};
  worker.onmessage=({data})=>{
    worker.terminate();
    const ms=performance.now()-begin;
    result=data;
    const verified=warehouseRouting.validateRoute({route:data,...options});
    get('warnings').textContent=[data.error,...verified.errors,...(data.skippedCases ?? []).map(item=>'Отложено № '+item.number),
      ...data.unroutableCases.map(entry=>
      '№ '+entry.number+' ('+inputs[entry.number-90000]+'): '+entry.code)].filter(Boolean).join('\n');
    get('comparison').textContent=[
      'Исходный: '+format(data.originalDistance)+' · '+(data.originalOrder ?? []).join(' → '),
      'Расчёт: '+format(data.totalDistance)+' · '+data.stops.map(stop=>stop.accessNodeId).join(' → '),
      'Открытия: '+(data.originalOpenings ?? '—')+' → '+(data.openings ?? '—'),
      'Коридоры: '+data.corridors.join(' → '),
      (data.algorithm ?? '—')+' · '+ms.toFixed(1)+' мс · '+(verified.valid?'проверен':'ошибка')
    ].join('\n');
    get('stops').replaceChildren(...data.stops.map(stop=>{
      const li=document.createElement('li');
      li.textContent=stop.aisleId+' · '+stop.folders.map(f=>f.folderId+' — № '+f.cases.join(', ')).join(' / ');
      return li;
    }));
    draw();
  };
  worker.postMessage(options);
}
async function initialize() {
  plan.src='plan.jpg';
  const response=await fetch('warehouse-navigation.json');
  if (!response.ok) throw Error('MODEL_MISSING');
  layer=await response.json();
  await plan.decode();
  if (layer.map.sha256!==warehousePackage.mapHash || layer.map.width!==plan.naturalWidth || layer.map.height!==plan.naturalHeight) throw Error('MAP_MISMATCH');
  warehouseRouting.navigationGraph(layer);
  for (const key of Object.keys(samples)) get('demo').add(new Option(key,key));
  for (const node of layer.nodes) get('origin').add(new Option(node.id,node.id));
  for (const aisle of layer.aisles) get('closed').add(new Option(aisle.id+' · '+aisle.accessibleRackSides.join(' / '),aisle.id));
  get('faces').textContent=layer.aisles.map(aisle=>aisle.id+' · '+aisle.accessibleRackSides.join(' / ')+' ← '+aisle.entryNodeId).join('\n');
  canvas.onclick=event=>{
    const box=canvas.getBoundingClientRect();
    const [x,y,w,h]=get('zoom').checked ? [538,601,1250,689] : [0,0,layer.map.width,layer.map.height];
    const px=x+(event.clientX-box.left)*w/box.width, py=y+(event.clientY-box.top)*h/box.height;
    const distance=node=>Math.hypot(node.x*layer.map.width-px,node.y*layer.map.height-py);
    const nearest=layer.nodes.reduce((a,b)=>distance(a)<distance(b)?a:b);
    const keys=Object.keys(layer.bindings).filter(key=>layer.bindings[key]===nearest.id);
    get('inspection').textContent=distance(nearest)<=24
      ? nearest.id+' · '+(keys.map(k=>k.replace(':',' · ряд ')).join(' / ') || nearest.type)
      : 'Нажмите ближе к узлу графа.';
  };
  get('demo').onchange=()=>{get('skip').value='';get('cases').value=samples[get('demo').value]; calculate();};
  for (const id of ['network','zones','route','zoom']) get(id).onchange=draw;
  get('run').onclick=calculate;
  get('closed').onchange=get('origin').onchange=get('skip').onchange=calculate;
  get('demo').value='Две группы';
  get('demo').onchange();
}
initialize().catch(error=>{get('warnings').textContent='Ошибка модели: '+error.message;});
