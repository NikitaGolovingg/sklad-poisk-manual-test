const singleCaseIcons = {
  home:'<path d="m3 11 9-7 9 7M5 10v10h5v-6h4v6h5V10"/>',
  cloud:'<path d="M7 18h11a4 4 0 0 0 .4-8 6.5 6.5 0 0 0-12.5 1.6A3.3 3.3 0 0 0 7 18Z"/>',
  plus:'<path d="M6 12h12m-6-6v12"/>',
  add:'<circle cx="12" cy="12" r="10"/><path d="M8 12h8m-4-4v8"/>',
  tick:'<path d="m5 12 4 4 10-10"/>',
  'circle-check':'<circle cx="12" cy="12" r="10"/><path d="m7.5 12 3 3 6-6"/>',
  clock:'<circle cx="12" cy="12" r="10"/><path d="M12 6.5V12l4 2.5"/>',
  reply:'<path d="m8 3-5 5 5 5M3 8h12a6 6 0 0 1 0 12h-3"/>',
  retry:'<path d="M3 4v6h6M3 10a9 9 0 1 1 1 7"/>',
  pencil:'<path d="M4 16 16.5 3.5a2.8 2.8 0 0 1 4 4L8 20l-5 1zM14 6l4 4"/>',
  info:'<circle cx="12" cy="12" r="10"/><path d="M12 11v6m0-10h.01"/>',
  more:'<path d="M12 5h.01M12 12h.01M12 19h.01" stroke-width="3.5"/>',
  cross:'<path d="m6 6 12 12M18 6 6 18"/>',
  'circle-cross':'<circle cx="12" cy="12" r="10"/><path d="m9 9 6 6m0-6-6 6"/>',
  trash:'<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 3v7m4-7v7"/>',
  keyboard:'<rect x="2" y="5" width="20" height="14" rx="3"/><path d="M6 9h1m3 0h1m3 0h1m3 0h1M6 13h1m3 0h1m3 0h1m3 0h1M8 16h8"/>',
  camera:'<path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3"/>',
  chevron:'<path d="m9 5 7 7-7 7"/>',
  document:'<path d="M6 3h8l5 5v13H6zM14 3v6h5M9 13h7M9 17h7"/>',
  folder:'<path d="M3 8V5h7l2 2h9v2M3 9h19l-2 11H3z"/>',
  rack:'<path d="M3 3v18m18-18v18M3 12h18M3 19h18M7 5h3v4H7zm7 0h3v4h-3zM7 15h3m4 0h3"/>',
  place:'<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  layers:'<path d="m12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5"/>',
  exit:'<path d="M16 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h11m-4-8h9m-4-4 4 4-4 4"/>',
  return:'<path d="M8 5 3 10l5 5m-5-5h12a5 5 0 0 1 5 5v2a3 3 0 0 1-3 3H5a2 2 0 0 1-2-2v-2"/>',
  check:'<rect x="3" y="3" width="18" height="18" rx="4"/><path d="m7 12 3 3 7-7"/>',
  search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>'
};
function singleIcon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round">${singleCaseIcons[name]}</svg>`;
}
function singleText(value) {
  return String(value ?? '—').replace(/[&<>"']/g, character =>
    ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[character]);
}
function folderRange(value) {
  return singleText(String(value).replace(/(\d)\s*[-–—]\s*(?=\d)/g, '$1 – '));
}
function singleAction(text, action, icon) {
  return `<button type="button" class="primary single-action" data-action="${action}">${singleIcon(icon)}${text}</button>`;
}
function bottomAction(text, action, icon) {
  return `<div class="bottom-action"><div class="bottom-action-inner">${singleAction(text,action,icon)}</div></div>`;
}
function locationRows(rows) {
  return `<dl>${rows.map(([icon, label, value]) => `<div class="single-row">
    ${singleIcon(icon)}<dt>${label}:</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}
function shelfPosition(item) {
  if (Number.isInteger(item?.position)) return item.position;
  const suffix = typeof item?.place === 'string' && item.place.match(/-(?:П)?(\d+)$/);
  return suffix ? Number(suffix[1]) : null;
}
function rackNumber({rack}) {
  return typeof rack === 'string' ? rack.match(/^(?:С-)?(\d+)$/u)?.[1] : undefined;
}
function rackSide({side}) {
  const letter = typeof side === 'string' ? side.toUpperCase() : '';
  return letter === 'А' || letter === 'Б' ? letter : '';
}
function rackWithSide(item) {
  return singleText([rackNumber(item) ?? item.rack ?? '—', rackSide(item)].filter(Boolean).join(' '));
}
function sectionParts(item) {
  const rack = rackNumber(item);
  const side = rackSide(item);
  const {row, tier} = item;
  if (rack && (side || item.side === null) && [row, tier].every(value => Number.isInteger(value) && value >= 1 && value <= 9)) {
    return [rack, side, row, tier];
  }
}
function sectionValue(item) {
  const parts = sectionParts(item);
  if (!parts) return '—';
  const [rack, side, row, tier] = parts;
  return addressValue('section', parts.join(''), 'Что означает номер секции',
    `${rack} — стеллаж, ${side ? `${side} — сторона, ` : ''}${row} — ряд, ${tier} — ярус.`);
}
function placeValue(item) {
  return addressValue('place', singleText(shelfPosition(item)), 'Как считать места на полке',
    'Считайте места слева направо, стоя лицом к полке.');
}
function addressValue(kind, value, label, explanation) {
  return `<span class="address-value ${kind}-value"><span class="address-number">${value}</span>
    <button class="address-help ${kind}-help" type="button" aria-label="${label}"
      aria-controls="${kind}-explanation" aria-expanded="false"><span aria-hidden="true">?</span></button>
  </span>
  <span id="${kind}-explanation" class="address-explanation" hidden>${explanation}</span>`;
}
function singleCard(item, kind) {
  const rows = [['rack','Стеллаж',rackWithSide(item)], ['layers','Секция',sectionValue(item)]];
  if (kind !== 'result') {
    rows.push(['place','Место',placeValue(item)]);
    rows.push(['folder','Папка',folderRange(item.folder)]);
  }
  return `<article class="single-card${kind === 'result' ? ' single-card-result' : ''}">
    <div class="single-card-title">${singleIcon('document')}<strong>Дело № ${singleText(item.number)}</strong></div>
    ${locationRows(rows)}
    ${kind === 'result' ? singleAction('К расположению дела','single-location','place') : ''}
  </article>`;
}
function singleResult(item) {
  return `<section class="single-result">${singleCard(item,'result')}</section>`;
}
function singleLocation(item, {header, extra = '', action = bottomAction('Забрать дело','single-return','exit')} = {}) {
  return `<section class="single-screen single-location has-bottom-action">
    ${header ?? `<h1 class="visually-hidden" data-screen-heading tabindex="-1">Расположение дела</h1>
    ${warehouseMap(item)}`}
    ${singleCard(item,'location')}
    ${extra}${action}
  </section>`;
}
function shelfPreview(item) {
  const [left, right] = Array.isArray(item.neighbors) ? item.neighbors : [];
  const slots = [left, item, right];
  return `<figure class="shelf-preview" aria-label="Схема возврата папки"><ul role="list">${slots.map((slot, index) => {
    const target = index === 1;
    const edge = index === 0 && item.position === 1 || index === 2 && item.shelfEnd === item.position && Number.isInteger(item.position);
    if (edge) return `<li class="shelf-slot shelf-edge shelf-edge-${index === 0 ? 'left' : 'right'}">
      <span class="visually-hidden">Край стеллажа</span></li>`;
    const folder = typeof slot === 'string' ? slot : slot?.folder;
    return `<li class="shelf-slot${folder ? '' : ' shelf-slot-unknown'}"${target ? ' aria-current="true"' : ''}>
      ${target ? '<span class="visually-hidden">Вернуть сюда. </span>' : ''}
      <span class="shelf-folder">${folder ? folderRange(folder) : 'Нет данных'}</span>
      <span class="shelf-place">${singleText(shelfPosition(slot))}</span>
    </li>`;
  }).join('')}</ul></figure>`;
}
function singleReturn(item, {confirmAction = 'single-done'} = {}) {
  return `<section class="single-screen single-return has-bottom-action">
    <div class="single-return-hint">${singleIcon('return')}<h1 data-screen-heading tabindex="-1">Верните папку на место:</h1></div>
    <section class="return-address" aria-label="Адрес папки">${locationRows([
      ['folder','Папка',folderRange(item.folder)],
      ['layers','Секция',sectionValue(item)],
      ['place','Место',placeValue(item)]
    ])}</section>
    ${shelfPreview(item)}
    ${bottomAction('Подтвердить возврат',confirmAction,'check')}
  </section>`;
}
function singleDone(item) {
  return `<section class="single-screen single-confirmation">
    <article class="success"><b aria-hidden="true">✓</b><h1 data-screen-heading tabindex="-1">Папка возвращена!</h1><p>Папка ${singleText(item.folder)} успешно возвращена на место.</p></article>
    ${singleAction('К новому поиску','search','search')}
  </section>`;
}
