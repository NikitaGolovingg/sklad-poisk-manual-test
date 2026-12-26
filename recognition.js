
'use strict';

// Preserve offsets by masking only the spans that cannot be case numbers.
function extractCases(source) {
  const ignored = /(?:\+?7|8)[\s(-]*\d{3}[\s)-]*\d{3}[- ]?\d{2}[- ]?\d{2}|\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d\d-\d\d|\d\d?:\d\d(?::\d\d)?)\b|^\s*\d{1,3}[.)](?=\s|\d{3})|(?:тел(?:ефон)?\.?|моб\.?)\s*:?\s*[\d ()+-]+/gimu;
  const masked=source.replace(ignored,v=>' '.repeat(v.length))
    // A year attached to a 1C identifier is metadata. Never expand a numeric range.
    .replace(/(\d{4,6})(\s*[-–—]\s*(?:19|20)\d{2}\b(?:\s*[-–—]\s*(?:19|20)\d{2}\b)?)/gu,
      (_,id,suffix)=>id+' '.repeat(suffix.length));
  const result=[];
  for(const token of masked.matchAll(/[\p{L}\d?]+(?:\s*[-–—]\s*[\d?]+)?/gu)){
    const raw=token[0];
    if(!/\d/.test(raw)) continue;
    const prefix=masked.slice(Math.max(0,token.index-15),token.index);
    const explicit=/(?:№|дел[оа]|#)\s*$/iu.test(prefix);
    if(!explicit && (/[-–—]\s*$/.test(prefix) && /^(?:19|20)\d\d$/.test(raw))) continue;
    if(!explicit && (raw.length>15 || /^\d{7,}$/.test(raw) || /^(19|20)\d\d$/.test(raw) && /^\s*г/.test(masked.slice(token.index+raw.length)))) continue;
    if(!explicit && /(?:паспорт|индекс|снилс|инн|исх\.|вх\.)\s*[:№]?\s*$/iu.test(prefix)) continue;
    if(!explicit && raw.length<3 && !/^\d+$/.test(raw)) continue;
    result.push({raw,start:token.index,end:token.index+raw.length,uncertain:!explicit && raw.length<3});
  }
  return result;
}


let scanDraft;
let scanPage='source';
let scanError='';
let scanIndex=0;
let scanEditor;
let scanJob;
let scanSaving=false;
let scanWrites=Promise.resolve();
const scanUrls=[];
let packReady=false;
let packLoading;
const scanKey='recognition:'+manualKey;
const scanEntry=()=>manualButton(scanDraft?'Продолжить распознавание':'По фото или тексту','scan-source');
function storeDraft(value){
  // Snapshot small fields only. IndexedDB clones immutable photo blobs on write.
  const copy=value && {...value,rows:value.rows.map(row=>({...row,refs:row.refs.slice()})),photos:value.photos.map(p=>({...p}))};
  scanWrites=scanWrites.catch(()=>{}).then(async()=>{
    const db=await manualDb;
    if(!db) throw Error();
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('state','readwrite');
      const store=tx.objectStore('state');
      if(copy) store.put(copy,scanKey);
      else store.delete(scanKey);
      tx.oncomplete=resolve;
      tx.onabort=reject;
    });
  });
  return scanWrites;
}
function persistScan(){
  storeDraft(scanDraft).catch(()=>scanNotice('Не удалось сохранить черновик. Проверьте свободное место.'));
}
async function restoreRecognition(){
  const db=await manualDb;
  if(!db) return;
  clearScanMemory();
  const saved=await new Promise(resolve=>{
    const req=db.transaction('state').objectStore('state').get(scanKey);
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>resolve(null);
  });
  if(saved && saved.session===(manualState.active?.id??null) && saved.revision===catalog.revision){
    scanDraft=saved;
    scanIndex=0;
    scanPage=saved.page;
    if(saved.interrupted) scanError='Обработка прервана. Запустите распознавание ещё раз.';
  } else if(saved) await storeDraft(null).catch(()=>{});
}
function scanNotice(message){
  scanError=message;
  const node=app.querySelector('#scan-status');
  if(node) node.textContent=message;
}
function stopReading(){
  if(!scanJob) return;
  scanJob.worker?.terminate();
  scanJob=null;
}
function releaseRecognitionView(){
  stopReading();
  for(const url of scanUrls.splice(0)) URL.revokeObjectURL(url);
}
function scanShow(page,message=''){
  releaseRecognitionView();
  scanPage=page;
  scanError=message;
  if(scanDraft && !['edit','original','busy'].includes(page)){
    scanDraft.page=page;
    persistScan();
  }
  if(currentScreen!=='recognition') return render('recognition');
  app.innerHTML=recognitionView();
  syncHeader();
  window.scrollTo(0,0);
}
function recognitionBack(){
  if(scanSaving) return true;
  if(scanPage==='source') return false;
  if(scanPage==='busy') scanShow('photos','Распознавание остановлено. Можно повторить.');
  else if(scanPage==='edit') scanShow(scanEditor.back);
  else if(scanPage==='original') scanShow('review');
  else if(scanPage==='review') scanShow(scanDraft.photos.length?'photos':'text');
  else scanShow('source');
  return true;
}
function scanCheck(value,state=manualState){
  if(!/^\d+$/.test(value) || +value<6 || +value>210300) return {reason:'Требуется проверка номера'};
  const number=Number(value);
  if(manualItems(state.active).some(i=>i.number===number)) return {reason:'Уже в подборке',locked:true};
  if(state.extracted[number] || catalog.caseStates?.[number]==='extracted') return {reason:'Дело уже изъято',locked:true};
  const match=warehousePackage.lookup(catalog,number);
  if(!match) return {reason:warehousePackage.requiresAddressCheck(catalog,number)?'Адрес требует сверки':'Адрес в каталоге не определён'};
  return {number,match};
}
function scanAddress(check){
  return check.reason || 'Адрес: '+(sectionParts(check.match)?.join('') || singleText(check.match.place));
}
function mergeRows(rows){
  const unique=new Map();
  for(const row of rows){
    const key=/^\d+$/.test(row.value)?String(Number(row.value)):row.value;
    const first=unique.get(key);
    if(!first) unique.set(key,row);
    else {
      first.refs.push(...row.refs);
      first.selected ||= row.selected;
      first.uncertain ||= row.uncertain;
      first.edited ||= row.edited;
    }
  }
  return [...unique.values()];
}
function updateScanRows(refs){
  const rows=refs.map(ref=>({
    value:ref.raw,refs:[ref],uncertain:ref.uncertain,
    selected:!ref.uncertain && !!scanCheck(ref.raw).match
  }));
  // Reuse a correction only when its original occurrence can be identified.
  const kept=scanDraft.rows.filter(r=>r.edited);
  for(const row of kept){
    const updated=row.refs.filter(r=>r.manual && scanDraft.photos.some(p=>p.id===r.image));
    for(const old of row.refs){
      const same=rows.filter(r=>r.refs.some(ref=>ref.raw===old.raw && ref.image===old.image &&
        (old.image ? JSON.stringify(ref.transform)===JSON.stringify(old.transform) &&
          ref.box.every((v,i)=>Math.abs(v-old.box[i])<.01) : ref.start===old.start)));
      if(same.length===1) {
        updated.push(...same[0].refs);
        rows.splice(rows.indexOf(same[0]),1);
      }
    }
    row.refs=updated;
  }
  scanDraft.rows=mergeRows([...kept,...rows]);
  scanDraft.interrupted=false;
  scanShow('review',kept.length?'Ваши исправления сохранены. Сверьте их с новым списком.':'');
}
function scanSelection(){
  const chosen=scanDraft.rows.filter(r=>r.selected);
  const invalid=chosen.filter(r=>r.uncertain || !scanCheck(r.value).match).length;
  return {count:chosen.length,eligible:chosen.length-invalid,disabled:!chosen.length || scanSaving || invalid>0,
    message:invalid?'Проверьте выбранные номера: '+invalid:!chosen.length?'Выберите проверенные номера.':''};
}
async function commitScan(){
  if(scanSaving || manualWritePending || scanSelection().disabled) return;
  scanSaving=true;
  const button=app.querySelector('[data-action=scan-commit]');
  button.disabled=true;
  try{
    await scanWrites.catch(()=>{});
    await manualTransaction((state,store)=>{
      if((state.active?.id??null)!==scanDraft.session || catalog.revision!==scanDraft.revision)
        throw Error('Подборка изменилась. Проверьте результат ещё раз.');
      for(const row of scanDraft.rows.filter(r=>r.selected)){
        const result=scanCheck(row.value,state);
        if(!result.match || row.uncertain) throw Error('Проверьте выбранные номера.');
        addManualItem(state,result);
      }
      store.delete(scanKey);
    });
    clearScanMemory();
    trail.length=0;
    showManualList();
    void syncManualEvents();
  }catch{
    button.disabled=false;
    scanNotice('Не удалось сохранить подборку. Проверьте номера и свободное место. Черновик оставлен.');
  }finally{scanSaving=false}
}


async function prepareRecognitionPack(){
  if(packLoading) return packLoading;
  packLoading=(async()=>{
    try {
      await workerRelease('ocr-check').catch(()=>workerRelease('ocr-install'));
      packReady=true;
    } catch { packReady=false; }
    finally {
      packLoading=null;
      const status=app.querySelector('#ocr-pack');
      if(status) status.textContent=packReady?'Распознавание фото готово без сети.':'Для фото подготовьте модуль с интернетом.';
    }
  })();
  return packLoading;
}
function loadScanEngine(){
  if(window.Tesseract) return Promise.resolve(window.Tesseract);
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    script.src='ocr.js';
    script.onload=()=>resolve(window.Tesseract);
    script.onerror=reject;
    document.head.append(script);
  });
}
async function scanCanvas(photo){
  const image=new Image();
  const url=URL.createObjectURL(photo.blob);
  try{
    image.src=url;
    await image.decode();
    const canvas=document.createElement('canvas');
    const odd=photo.turn%2;
    const w=odd?image.naturalHeight:image.naturalWidth;
    const h=odd?image.naturalWidth:image.naturalHeight;
    const scale=Math.min(1,2300/Math.max(w,h));
    const [x,y,width,height]=photo.crop;
    canvas.width=Math.max(1,Math.round(w*scale*width));
    canvas.height=Math.max(1,Math.round(h*scale*height));
    const ctx=canvas.getContext('2d',{alpha:false});
    ctx.fillStyle='white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.translate((.5-x)*w*scale,(.5-y)*h*scale);
    ctx.rotate(photo.turn*Math.PI/2);
    ctx.drawImage(image,-image.width*scale/2,-image.height*scale/2,image.width*scale,image.height*scale);
    return canvas;
  }finally{URL.revokeObjectURL(url)}
}
const scanBlob=canvas=>new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(Error()),'image/jpeg',.92));
async function importScanPhotos(files,replace){
  const draft=scanDraft;
  if(!files.length || scanJob) return;
  scanNotice('Открываем фото…');
  const job=scanJob={};
  draft.page="photos";
  try{
    for(const file of files){
      const photo={id:crypto.randomUUID(),turn:0,crop:[0,0,1,1]};
      const canvas=await scanCanvas({...photo,blob:file});
      photo.width=canvas.width;
      photo.height=canvas.height;
      photo.blob=await scanBlob(canvas);
      canvas.width=0;
      if(scanJob!==job) return;
      if(replace) draft.photos.splice(scanIndex,1,photo);
      else scanIndex=draft.photos.push(photo)-1;
      persistScan();
    }
    scanShow('photos');
  }catch{
    if(scanJob===job) scanShow(draft.photos.length?'photos':'source','Не удалось открыть фото. Выберите JPEG или PNG из галереи либо вставьте текст.');
  }finally{if(scanJob===job) scanJob=null}
}
function displayScanPhoto(){
  const photo=scanDraft.photos[scanIndex];
  if(!photo) return '';
  const scanUrl=URL.createObjectURL(scanPage==='photos'?photo.blob:photo.view??photo.blob);
  scanUrls.push(scanUrl);
  const frames=scanDraft.rows.flatMap(row=>row.refs).filter(ref=>ref.image===photo.id && !ref.manual && scanPage==='original');
  return `<div class="scan-zoom"><div class="scan-sheet"><img alt="Оригинал заявки" src="${scanUrl}">${frames.map(({box})=>
    `<span style="left:${box[0]*100}%;top:${box[1]*100}%;width:${box[2]*100}%;height:${box[3]*100}%"></span>`).join('')}</div></div>
    <label>Масштаб <input type="range" min="100" max="400" value="100" id="scan-scale"></label>
    <div class="scan-switch">${scanBtn('‹','prev',scanIndex===0)}Фото ${scanIndex+1} из ${scanDraft.photos.length}${scanBtn('›','next',scanIndex+1===scanDraft.photos.length)}</div>`;
}
function drawScanCrop(ref){
  const photo=scanDraft.photos.find(p=>p.id===ref.image);
  if(!photo) return '';
  const scanUrl=URL.createObjectURL(scanPage==='photos'?photo.blob:photo.view??photo.blob);
  scanUrls.push(scanUrl);
  const [x,y,w,h]=ref.box;
  const scale=100/(w+0.04);
  const height=(h+.02)*scale*(photo.displayRatio??photo.height/photo.width);
  return `<div class="scan-fragment" style="height:auto;max-height:44vh;overflow:auto;aspect-ratio:100 / ${height}"><img alt="Фрагмент с номером" style="width:${scale}%;margin-left:${(.02-x)*scale}%;margin-top:${(.01-y)*scale*(photo.displayRatio??photo.height/photo.width)}%" src="${scanUrl}"></div>`;
}

// Estimate the local paper brightness on small tiles. Preserve image dimensions for overlays.
function normalizeScan(canvas){
  const ctx=canvas.getContext('2d');
  const {width,height}=canvas;
  const pixels=ctx.getImageData(0,0,width,height);
  const bytes=pixels.data;
  const stride=64;
  for(let y=0;y<height;y+=stride) for(let x=0;x<width;x+=stride){
    const bottom=Math.min(height,y+stride),right=Math.min(width,x+stride);
    let white=100;
    for(let i=y;i<bottom;i+=3) for(let j=x;j<right;j+=3)
      white=Math.max(white,bytes[(i*width+j)*4+1]);
    for(let i=y;i<bottom;i++) for(let j=x;j<right;j++){
      const k=(i*width+j)*4;
      const gray=(bytes[k]+2*bytes[k+1]+bytes[k+2])/4;
      bytes[k]=bytes[k+1]=bytes[k+2]=(gray/white-.08)*277;
    }
  }
  ctx.putImageData(pixels,0,0);
}

async function recognizePhotos(){
  if(scanJob || !scanDraft.photos.length) return;
  scanDraft.interrupted=true;
  persistScan();
  scanShow('busy');
  const job=scanJob={previews:[]};
  try{
    await scanWrites;
    await prepareRecognitionPack();
    if(scanJob!==job) return;
    if(!packReady) return scanShow('photos','Для фото подключитесь к интернету и подготовьте модуль. Ввод по номеру и текст доступны без него.');
    const engine=await loadScanEngine();
    if(scanJob!==job) return;
    const asset=name=>new URL(name,document.baseURI).href;
    const worker=await engine.createWorker('eng',1,{
      workerPath:asset('ocr-worker.js'),corePath:asset('ocr-core.wasm.js'),langPath:asset('.'),
      workerBlobURL:false,cacheMethod:'none',errorHandler:()=>{},
      logger:event=>{
        if(scanJob===job && event.status==='recognizing text') app.querySelector('progress').value=event.progress;
      }
    });
    if(scanJob!==job) return worker.terminate();
    job.worker=worker;
    await worker.setParameters({tessedit_pageseg_mode:engine.PSM.SINGLE_BLOCK});
    const refs=[];
    for(const [index,photo] of scanDraft.photos.entries()){
      app.querySelector('#scan-index').textContent='Фото '+(index+1)+' из '+scanDraft.photos.length;
      app.querySelector('progress').removeAttribute('value');
      const canvas=await scanCanvas(photo);
      if(scanJob!==job) return;
      const {width,height}=canvas;
      const changed=photo.turn || photo.crop.join(',')!=='0,0,1,1';
      const view=changed?await scanBlob(canvas):null;
      if(scanJob!==job) return;
      job.previews.push({photo,view,width,height});
      normalizeScan(canvas);
      if(scanJob!==job) return;
      const {data}=await worker.recognize(canvas,{}, {blocks:true});
      canvas.width=0;
      if(scanJob!==job) return;
      for(const block of data.blocks??[]) for(const paragraph of block.paragraphs) for(const line of paragraph.lines){
        const words=line.words;
        const source=words.map(w=>w.text).join(' ');
        let offset=0;
        const tokens=extractCases(source);
        for(const word of words){
          const {x0,y0,x1,y1}=word.bbox;
          for(const token of tokens.filter(t=>t.start>=offset && t.start<offset+word.text.length)){
            if(token.raw.length<3 && !/^\d+$/.test(token.raw)) continue;
            refs.push({raw:token.raw,image:photo.id,confidence:word.confidence,uncertain:true,
              transform:{turn:photo.turn,crop:photo.crop},box:[x0/width,y0/height,(x1-x0)/width,(y1-y0)/height]});
          }
          offset+=word.text.length+1;
        }
      }
    }
    for(const {photo,view,width,height} of job.previews) {
      photo.view=view;
      photo.displayRatio=height/width;
    }
    updateScanRows(refs);
  }catch{
    if(scanJob===job) scanShow('photos','Не удалось обработать фото. Обрежьте снимок, замените его или добавьте номера вручную.');
  }finally{
    if(scanJob===job) stopReading();
  }
}


const scanBtn=(label,action,disabled=false)=>`<button type="button" class="photo-button" data-action="scan-${action}" ${disabled?'disabled':''}>${label}</button>`;
function scanSubmit(){
  const {eligible,disabled,message}=scanSelection();
  return `<div class="bottom-action"><div class="bottom-action-inner"><p id="scan-block" role="status">${message}</p><button class="primary single-action" data-action="scan-commit" ${disabled?'disabled':''}>Добавить в подборку (${eligible})</button></div></div>`;
}
function scanReview(){
  const {rows}=scanDraft;
  const {count}=scanSelection();
  return `<p>Уникальных номеров: ${rows.length} · Выбрано: <b id="scan-count">${count}</b></p>
    ${scanBtn('Сверить с оригиналом','original')}
    ${!rows.length?'<p>Номера не обнаружены. Проверьте оригинал, обрежьте снимок или введите номер вручную.</p>':''}
    <ol class="scan-list">${rows.map((row,i)=>{
      const result=scanCheck(row.value);
      return `<li class="scan-card">
        <label><input type="checkbox" data-row="${i}" ${row.selected?'checked':''} ${result.locked?'disabled':''}>
          <span><strong>Дело № ${singleText(row.value)}</strong>
          <small>${scanAddress(result)}</small>${row.uncertain?'<small>Проверьте номер по оригиналу</small>':''}</span></label>
        <button data-action="scan-menu" data-index="${i}" aria-label="Действия с номером ${singleText(row.value)}" aria-expanded="false">⋮</button>
        <div class="scan-menu" hidden>${scanBtn('Исправить номер','edit')}${scanBtn('Исключить из списка','remove')}</div></li>`;
    }).join('')}</ol>${scanBtn('Добавить номер','new')}${scanBtn('Повторить распознавание','again')}${scanSubmit()}`;
}
function scanOriginal(){
  if(scanDraft.photos.length) return displayScanPhoto();
  let end=0;
  let html='';
  const spans=scanDraft.rows.flatMap(row=>row.refs).filter(r=>!r.image).sort((a,b)=>a.start-b.start);
  for(const {start,end:to} of spans){
    if(start<end) continue;
    html+=singleText(scanDraft.text.slice(end,start))+'<mark>'+singleText(scanDraft.text.slice(start,to))+'</mark>';
    end=to;
  }
  return '<pre>'+html+singleText(scanDraft.text.slice(end))+'</pre>';
}
function scanEditorView(){
  const row=scanDraft.rows[scanEditor.index];
  const refs=row?.refs??scanEditor.refs??[];
  const original=refs.map(ref=>ref.image?drawScanCrop(ref):
    '<pre>'+singleText(scanDraft.text.slice(Math.max(0,ref.start-32),ref.end+32))+'</pre>').join('');
  return `${original}<label>Номер дела<input id="scan-number" inputmode="numeric" autocomplete="off" value="${singleText(row?.value??'')}"></label>
    <p id="scan-address" role="status">${row?scanAddress(scanCheck(row.value)):''}</p>
    ${scanBtn('Сохранить','save')}${scanBtn('Отмена','cancel')}`;
}
function recognitionView(){
  const heading={source:'По фото или тексту',text:'Вставить текст',photos:'Проверка фотографий',busy:'Распознаём номера дел',
    review:'Результат распознавания',original:'Сверка с оригиналом',edit:scanEditor?.index>=0?'Исправить номер':'Добавить номер'};
  let body='';
  switch(scanPage){
    case 'source':
      body=scanDraft?scanBtn('Продолжить проверку','resume'):
        `${scanBtn(singleIcon('camera')+'Сделать фото','camera')}${scanBtn('Выбрать из галереи','gallery')}
        ${scanBtn(singleIcon('keyboard')+'Вставить текст','text')}
        <p id="ocr-pack">${packReady?'Распознавание фото готово без сети.':'Для фото нужно подготовить модуль распознавания.'}</p>
        ${packReady?'':scanBtn('Подготовить модуль фото','install')}`;
      break;
    case 'text':
      body=`<label>Список дел<textarea id="scan-text" rows="9" spellcheck="false" autocomplete="off" placeholder="Вставьте сообщение с номерами дел">${singleText(scanDraft.text)}</textarea></label>
        ${scanBtn('Очистить','clear')}${singleAction('Распознать номера','scan-read','keyboard')}`;
      break;
    case 'photos':
      body=displayScanPhoto()+scanBtn('Сбросить обрезку и поворот','reset')+`<div class="scan-pair">${scanBtn('↶ Влево','left')}${scanBtn('↷ Вправо','rotate')}${scanBtn('Обрезать','crop')}${scanBtn('Добавить фото','gallery')}
        ${scanBtn('Заменить','replace')}${scanBtn('Удалить фото','delete')}</div>
        ${scanBtn('Сделать фото','camera')}
        <p>Распознавание рассчитано на печатные цифры. Сверьте каждый номер, особенно рукописный.</p>
        ${singleAction('Распознать номера','scan-read','camera')}`;
      break;
    case 'busy':
      body='<p id="scan-index">Подготовка модуля…</p><progress max="1"></progress>'+scanBtn('Отмена','cancel');
      break;
    case 'review': body=scanReview(); break;
    case 'edit': body=scanEditorView(); break;
    case 'original': body=scanOriginal()+(scanDraft.photos.length?
      '<p>Если номер пропущен, увеличьте фото, оставьте нужную строку в окне и нажмите «Добавить номер».</p>':'')+scanBtn('Добавить номер','new')+scanBtn('К результатам','review'); break;
  }
  return `<section class="photo-screen scan ${scanPage==='review'?'has-bottom-action':''}"><h1 data-screen-heading tabindex="-1">${heading[scanPage]}</h1>
    <p id="scan-status" role="status">${singleText(scanError)}</p>${body}
    <input type="file" id="scan-camera" accept="image/*" capture="environment" hidden>
    <input type="file" id="scan-gallery" accept="image/*" multiple hidden>
    <input type="file" id="scan-replace" accept="image/*" hidden>
    ${scanDraft && ['source','photos','text','review'].includes(scanPage)?scanBtn('Удалить черновик','discard'):''}</section>`;
}
function clearScanMemory(){
  releaseRecognitionView();
  scanDraft=null;
  scanEditor=null;
  scanIndex=0;
  scanPage='source';
  scanError='';
}
function startDraft(){
  scanDraft={session:manualState.active?.id??null,revision:catalog.revision,rows:[],photos:[],text:'',page:'source'};
}
function scanEditSave(){
  const value=app.querySelector('#scan-number').value.trim();
  const check=scanCheck(value);
  if(!/^\d+$/.test(value) || +value<6 || +value>210300) return scanNotice('Введите номер от 6 до 210300.');
  const index=scanEditor.index;
  const row={value:String(+value),refs:scanDraft.rows[index]?.refs??scanEditor.refs??[],edited:true,selected:!!check.match,uncertain:false};
  const duplicate=scanDraft.rows.some((r,i)=>i!==index && Number(r.value)===+value);
  if(index<0) scanDraft.rows.push(row);
  else scanDraft.rows[index]=row;
  scanDraft.rows=mergeRows(scanDraft.rows);
  scanShow('review',duplicate?'Номер уже есть. Повторы объединены.':check.reason??'');
}
function scanCloseMenu(){
  const menu=app.querySelector('.scan-menu:not([hidden])');
  if(menu){
    menu.hidden=true;
    menu.previousElementSibling.setAttribute('aria-expanded','false');
  }
}
function handleScan(button){
  const action=button.dataset.action.slice(5);
  if(scanSaving || manualWritePending || (scanJob && action!=='cancel')) return;
  const photo=scanDraft?.photos[scanIndex];
  const index=Number(button.closest('.scan-card')?.querySelector('[data-row]').dataset.row);
  switch(action){
    case 'source':
      if(scanDraft && scanDraft.session!==(manualState.active?.id??null)) return alert('Подборка изменилась. Откройте приложение заново.');
      return scanShow(scanDraft?.page??'source',scanError);
    case 'resume':
      if(!scanDraft.rows.length && !scanDraft.photos.length && !scanDraft.text){
        clearScanMemory();
        return scanShow('source');
      }
      return scanShow(scanDraft.rows.length?'review':scanDraft.photos.length?'photos':'text');
    case 'install': return prepareRecognitionPack();
    case 'text': startDraft(); return scanShow('text');
    case 'clear':
      scanDraft.text='';
      app.querySelector('#scan-text').value='';
      return persistScan();
    case 'camera': case 'gallery': case 'replace': return app.querySelector('#scan-'+action).click();
    case 'next': case 'prev':
      scanIndex+=action==='next'?1:-1;
      return scanShow(scanPage);
    case 'reset':
      photo.turn=0;
      photo.crop=[0,0,1,1];
      return scanShow('photos');
    case 'left':
      photo.turn=(photo.turn+3)%4;
      photo.crop=[0,0,1,1];
      return scanShow('photos');
    case 'rotate':
      photo.turn=(photo.turn+1)%4;
      photo.crop=[0,0,1,1];
      return scanShow('photos');
    case 'crop': {
      const area=app.querySelector('.scan-zoom');
      const sheet=app.querySelector('.scan-sheet');
      const [x,y,w,h]=photo.crop;
      if(sheet.offsetWidth<=area.clientWidth && sheet.offsetHeight<=area.clientHeight)
        return scanNotice('Увеличьте фото и переместите нужную область в окно.');
      photo.crop=[x+w*area.scrollLeft/sheet.offsetWidth,y+h*area.scrollTop/sheet.offsetHeight,
        w*Math.min(1,area.clientWidth/sheet.offsetWidth),h*Math.min(1,area.clientHeight/sheet.offsetHeight)];
      return scanShow('photos');
    }
    case 'delete':
      if(scanDraft.photos.length===1 && scanDraft.rows.length){
        if(!confirm('Удалить последнее фото и результаты? Подборка сохранится.')) return;
        return discardScan();
      }
      if(scanDraft.photos.length===1) return discardScan();
      scanDraft.photos.splice(scanIndex,1);
      scanIndex=Math.max(0,scanIndex-1);
      return scanShow(scanDraft.photos.length?'photos':'source');
    case 'read':
      if(!scanDraft.photos.length && !scanDraft.text.trim()) return scanNotice('Вставьте список с номерами дел.');
      if(scanDraft.photos.length) return recognizePhotos();
      return updateScanRows(extractCases(scanDraft.text));
    case 'review': case 'original': return scanShow(action);
    case 'again': return recognitionBack();
    case 'new': case 'edit':
      scanEditor={index:action==='new'?-1:index,back:scanPage};
      if(action==='new' && scanPage==='original' && photo){
        const area=app.querySelector('.scan-zoom');
        const sheet=app.querySelector('.scan-sheet');
        const x=area.scrollLeft/sheet.offsetWidth,y=area.scrollTop/sheet.offsetHeight;
        const w=Math.min(1-x,area.clientWidth/sheet.offsetWidth),h=Math.min(1-y,area.clientHeight/sheet.offsetHeight);
        scanEditor.refs=[{image:photo.id,raw:'',manual:true,box:[x,y,w,h],transform:{turn:photo.turn,crop:photo.crop}}];
      }
      return scanShow('edit');
    case 'save': return scanEditSave();
    case 'cancel': return recognitionBack();
    case 'menu': {
      const menu=button.nextElementSibling;
      const open=menu.hidden;
      scanCloseMenu();
      menu.hidden=!open;
      button.setAttribute('aria-expanded',String(open));
      menu.classList.toggle('above',button.getBoundingClientRect().bottom+130>window.innerHeight-80);
      return;
    }
    case 'remove':
      scanDraft.rows.splice(index,1);
      return scanShow('review');
    case 'commit': return commitScan();
    case 'discard':
      if(!confirm('Удалить исходные материалы и результаты распознавания?')) return;
      return discardScan();
  }
}
function discardScan(){
  scanSaving=true;
  return storeDraft(null).then(()=>{
    clearScanMemory();
    scanShow('source');
  }).catch(()=>scanNotice('Не удалось удалить черновик.')).finally(()=>{scanSaving=false});
}
document.addEventListener('click',event=>{
  if(!event.target.closest('.scan-menu,[data-action=scan-menu]')) scanCloseMenu();
});
document.addEventListener('keydown',event=>{if(event.key==='Escape') scanCloseMenu()});


document.addEventListener('change',event=>{
  const field=event.target;
  if(currentScreen!=='recognition' || scanSaving) return;
  if(field.type==='file' && field.id.startsWith('scan-')){
    const files=[...field.files];
    field.value='';
    if(!files.length) return;
    if(!scanDraft) startDraft();
    void importScanPhotos(files,field.id==='scan-replace');
  }
  if(field.hasAttribute('data-row')){
    const row=scanDraft.rows[+field.dataset.row];
    row.selected=field.checked;
    persistScan();
    const {count,eligible,disabled,message}=scanSelection();
    app.querySelector('#scan-count').textContent=count;
    app.querySelector('#scan-block').textContent=message;
    const commit=app.querySelector('[data-action=scan-commit]');
    commit.disabled=disabled;
    commit.textContent='Добавить в подборку ('+eligible+')';
  }
});
document.addEventListener('input',event=>{
  const field=event.target;
  if(currentScreen!=='recognition' || scanSaving) return;
  if(field.id==='scan-text'){
    scanDraft.text=field.value;
    persistScan();
  }
  if(field.id==='scan-number') app.querySelector('#scan-address').textContent=scanAddress(scanCheck(field.value.trim()));
  if(field.id==='scan-scale') app.querySelector('.scan-sheet').style.width=field.value+'%';
});

