const warehousePackage = {
  // The worker reports the validated release actually used by this page.
  cacheName: null,
  cacheKey(id) {
    return 'warehouse-single-case-shell-' + id;
  },
  // Pixel coordinates in app.js are approved for this specific 1930 × 1320 map.
  mapHash: '208ceddc2641a947950cb0a1acd8b710371e60b4695b735c4b21954051dece09',
  manualSyncEndpoint: null,
  resources: ['index.html', 'style.css', 'package-config.js', 'single-case.js', 'app.js', 'manual-batch.js','recognition.js','warehouse-route.js','warehouse-navigation.json','route-session.js','navigation.html','navigation-lab.js',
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
