/* Km Empresa — Control diario de kilómetros y repostajes (Diésel y AdBlue)
 * 100% local, sin dependencias externas y compatible con PWA / offline.
 */
(() => {
  'use strict';

  const STORAGE_KEY = 'km_empresa_data_v1';
  const UI_STATE_KEY = 'km_empresa_ui_v1';
  const IDB_NAME = 'km_empresa_db';
  const IDB_STORE = 'backup';

  const MONTHS_ES = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
  ];
  const MONTHS_SHORT = [
    'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
    'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic',
  ];

  const VIEW_META = {
    dashboard: { title: 'Resumen', subtitle: 'Contabilidad mensual de kilómetros y gastos' },
    mileage: { title: 'Kilómetros', subtitle: 'Registro diario de salida y llegada' },
    fuel: { title: 'Repostajes', subtitle: 'Control de diésel y AdBlue' },
    reports: { title: 'Informes', subtitle: 'Resumen mensual, anual, Excel y PDF' },
    settings: { title: 'Ajustes', subtitle: 'Vehículo, formato Excel y copia de seguridad' },
  };

  const DEFAULT_DATA = () => ({
    version: 1,
    settings: {
      company: '',
      driver: '',
      plate: '',
      model: '',
      csvFormat: 'es', // 'es' (;) | 'intl' (,)
      theme: 'auto',   // 'auto' | 'light' | 'dark'
    },
    mileage: [], // { id, date: 'YYYY-MM-DD', startKm: number, endKm: number, note: string }
    fuel: [],    // { id, date: 'YYYY-MM-DD', type: 'diesel'|'adblue', cost: number, liters: number|null, pricePerLiter: number|null, odometer: number|null, station: string }
  });

  const now = new Date();
  const savedUI = loadUIState();
  const state = {
    data: loadData(),
    view: 'dashboard',
    year: savedUI.year ?? now.getFullYear(),
    month: savedUI.month ?? now.getMonth(), // 0-11
    chartMode: 'daily-km', // 'daily-km' | 'monthly-cost'
    fuelFilter: 'all',     // 'all' | 'diesel' | 'adblue'
    reportMode: 'monthly', // 'monthly' | 'annual'
    deferredInstallPrompt: null,
    kmStartEdited: false,
    fuelEdited: [],
    storageOk: checkLocalStorageWritable(),
    idbOk: false,
    lastSavedAt: savedUI.lastSavedAt || null,
    fileHandle: null,
    fileName: '',
    fileSyncState: 'none', // 'none' | 'linked' | 'needs-permission' | 'error' | 'unsupported'
    bulkEditMode: false,
    bulkDraft: [],
  };

  // ===== PERSISTENCIA (localStorage + IndexedDB + archivo PC opcional) =====
  function checkLocalStorageWritable() {
    try {
      const k = '__km_empresa_probe__';
      localStorage.setItem(k, '1');
      localStorage.removeItem(k);
      return true;
    } catch {
      return false;
    }
  }

  function loadUIState() {
    try {
      const raw = localStorage.getItem(UI_STATE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      const y = Number(parsed.year);
      const m = Number(parsed.month);
      return {
        year: Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : null,
        month: Number.isInteger(m) && m >= 0 && m <= 11 ? m : null,
        lastSavedAt: typeof parsed.lastSavedAt === 'string' ? parsed.lastSavedAt : null,
      };
    } catch {
      return {};
    }
  }

  function saveUIState() {
    try {
      localStorage.setItem(UI_STATE_KEY, JSON.stringify({
        year: state.year,
        month: state.month,
        lastSavedAt: state.lastSavedAt,
      }));
    } catch {}
  }

  function normalizeLoadedData(parsed) {
    const base = DEFAULT_DATA();
    if (!parsed || typeof parsed !== 'object') return base;
    return {
      version: 1,
      settings: { ...base.settings, ...(parsed.settings || {}) },
      mileage: Array.isArray(parsed.mileage) ? parsed.mileage.map(sanitizeMileage).filter(Boolean) : [],
      fuel: Array.isArray(parsed.fuel) ? parsed.fuel.map(sanitizeFuel).filter(Boolean) : [],
    };
  }

  function hasAnyContent(data) {
    if (!data) return false;
    const s = data.settings || {};
    return (
      (data.mileage && data.mileage.length > 0) ||
      (data.fuel && data.fuel.length > 0) ||
      Boolean(s.company || s.driver || s.plate || s.model)
    );
  }

  function loadData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return DEFAULT_DATA();
      return normalizeLoadedData(JSON.parse(raw));
    } catch {
      return DEFAULT_DATA();
    }
  }

  function saveData() {
    const stamp = new Date().toISOString();
    let ok = false;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.data));
      ok = true;
    } catch {
      ok = false;
    }
    state.storageOk = ok;
    if (ok) {
      state.lastSavedAt = stamp;
      saveUIState();
    } else {
      showToast('No se pudieron guardar los datos en este navegador.');
    }
    // Espejo asíncrono en IndexedDB para mayor seguridad
    idbPut('main', { data: state.data, savedAt: stamp }).catch(() => {});
    // Si hay archivo del PC vinculado, guardar también en disco
    if (state.fileHandle && state.fileSyncState === 'linked') {
      writeToLinkedFile(state.fileHandle, state.data).catch(() => {
        state.fileSyncState = 'needs-permission';
        updateSaveStatusUI();
      });
    }
    updateSaveStatusUI();
  }

  // IndexedDB helpers
  function openIDB() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB no disponible'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function idbGet(key) {
    return openIDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  }

  function idbPut(key, value) {
    return openIDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).put(value, key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    }));
  }

  function idbDelete(key) {
    return openIDB().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const req = tx.objectStore(IDB_STORE).delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    }));
  }

  function supportsFileSync() {
    return typeof window.showSaveFilePicker === 'function';
  }

  async function writeToLinkedFile(handle, data) {
    const writable = await handle.createWritable();
    await writable.write(JSON.stringify(data, null, 2));
    await writable.close();
  }

  async function linkAutoSaveFile() {
    if (!supportsFileSync()) {
      showToast('Esta función requiere Chrome o Edge en ordenador.');
      return;
    }
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: 'km-empresa-datos.json',
        types: [{ description: 'Datos Km Empresa (JSON)', accept: { 'application/json': ['.json'] } }],
      });
      await writeToLinkedFile(handle, state.data);
      state.fileHandle = handle;
      state.fileName = handle.name || 'km-empresa-datos.json';
      state.fileSyncState = 'linked';
      await idbPut('fileHandle', handle).catch(() => {});
      updateSaveStatusUI();
      showToast(`Archivo vinculado: ${state.fileName}`);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      showToast('No se pudo vincular el archivo.');
    }
  }

  async function reconnectAutoSaveFile() {
    if (!state.fileHandle) return;
    try {
      const perm = await state.fileHandle.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') {
        showToast('Permiso denegado para acceder al archivo.');
        return;
      }
      const file = await state.fileHandle.getFile();
      const text = await file.text();
      if (text && text.trim()) {
        const parsed = JSON.parse(text);
        if (parsed && (Array.isArray(parsed.mileage) || Array.isArray(parsed.fuel))) {
          const incoming = normalizeLoadedData(parsed);
          const localHas = hasAnyContent(state.data);
          const fileHas = hasAnyContent(incoming);
          if (fileHas && (!localHas || confirm(
            `El archivo "${state.fileName}" tiene ${incoming.mileage.length} registros de km y ${incoming.fuel.length} repostajes.\n\n` +
            'Pulsa Aceptar para CARGAR los datos del archivo, o Cancelar para sobrescribir el archivo con tus datos actuales.'
          ))) {
            state.data = incoming;
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state.data));
          } else {
            await writeToLinkedFile(state.fileHandle, state.data);
          }
        }
      } else {
        await writeToLinkedFile(state.fileHandle, state.data);
      }
      state.fileSyncState = 'linked';
      state.lastSavedAt = new Date().toISOString();
      saveUIState();
      render();
      showToast(`Archivo reconectado: ${state.fileName}`);
    } catch {
      state.fileSyncState = 'error';
      updateSaveStatusUI();
      showToast('No se pudo leer o actualizar el archivo vinculado.');
    }
  }

  async function unlinkAutoSaveFile() {
    state.fileHandle = null;
    state.fileName = '';
    state.fileSyncState = supportsFileSync() ? 'none' : 'unsupported';
    await idbDelete('fileHandle').catch(() => {});
    updateSaveStatusUI();
    showToast('Archivo desvinculado. El guardado en el navegador sigue activo.');
  }

  async function initAsyncPersistence() {
    // Pedir almacenamiento persistente para evitar borrados automáticos
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      navigator.storage.persist().catch(() => {});
    }

    // Recuperar desde IndexedDB si localStorage estaba vacío
    try {
      const mirror = await idbGet('main');
      state.idbOk = true;
      if (mirror && mirror.data && hasAnyContent(mirror.data) && !hasAnyContent(state.data)) {
        state.data = normalizeLoadedData(mirror.data);
        state.lastSavedAt = mirror.savedAt || new Date().toISOString();
        const latestDate = [
          ...state.data.mileage.map((m) => m.date),
          ...state.data.fuel.map((f) => f.date),
        ].sort().pop();
        if (latestDate) syncPeriodToDate(latestDate);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(state.data));
          saveUIState();
        } catch {}
        render();
        showToast('Datos recuperados automáticamente de la copia local.');
      } else if (hasAnyContent(state.data)) {
        idbPut('main', { data: state.data, savedAt: state.lastSavedAt || new Date().toISOString() }).catch(() => {});
      }
    } catch {
      state.idbOk = false;
    }

    // Comprobar soporte de archivo vinculado
    if (!supportsFileSync()) {
      state.fileSyncState = 'unsupported';
      updateSaveStatusUI();
      return;
    }

    try {
      const handle = await idbGet('fileHandle');
      if (handle) {
        state.fileHandle = handle;
        state.fileName = handle.name || 'archivo.json';
        const perm = typeof handle.queryPermission === 'function'
          ? await handle.queryPermission({ mode: 'readwrite' })
          : 'prompt';
        state.fileSyncState = perm === 'granted' ? 'linked' : 'needs-permission';
      }
    } catch {}

    updateSaveStatusUI();
  }

  function formatTimeShort(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function updateSaveStatusUI() {
    const timeStr = formatTimeShort(state.lastSavedAt);
    const shortText = state.storageOk
      ? (timeStr ? `Guardado · ${timeStr}` : 'Guardado automático')
      : 'Error al guardar';
    const sideText = state.storageOk
      ? (state.fileSyncState === 'linked'
          ? `Guardado + PC (${state.fileName})`
          : (timeStr ? `Guardado · ${timeStr}` : 'Guardado automático'))
      : 'Almacenamiento bloqueado';

    const sideBtn = document.getElementById('save-status-sidebar');
    const topBtn = document.getElementById('save-status-top');
    const banner = document.getElementById('storage-warning-banner');

    if (sideBtn) {
      sideBtn.classList.toggle('is-error', !state.storageOk);
      const t = sideBtn.querySelector('.save-text');
      if (t) t.textContent = sideText;
    }
    if (topBtn) {
      topBtn.classList.toggle('is-error', !state.storageOk);
      const t = topBtn.querySelector('.save-text');
      if (t) t.textContent = shortText;
    }
    if (banner) {
      banner.classList.toggle('hidden', state.storageOk);
    }

    // Panel de Ajustes
    const infoBox = document.getElementById('settings-save-info');
    const infoDot = document.getElementById('settings-save-dot');
    const infoTitle = document.getElementById('settings-save-title');
    const infoDetail = document.getElementById('settings-save-detail');
    if (infoBox && infoDot && infoTitle && infoDetail) {
      infoBox.classList.toggle('is-error', !state.storageOk);
      infoDot.className = `save-dot ${state.storageOk ? 'ok' : 'error'}`;
      if (state.storageOk) {
        const count = state.data.mileage.length + state.data.fuel.length;
        const engine = state.idbOk ? 'localStorage + IndexedDB' : 'localStorage del navegador';
        infoTitle.textContent = timeStr ? `Guardado automáticamente (${timeStr})` : 'Guardado automático activo';
        infoDetail.textContent = `Actualmente hay ${count} ${count === 1 ? 'registro guardado' : 'registros guardados'} en este dispositivo (${engine}). Siguen aquí aunque cierres el programa.`;
      } else {
        infoTitle.textContent = 'El navegador está bloqueando el guardado';
        infoDetail.textContent = 'Abre la app fuera del modo incógnito o descarga una copia JSON después de añadir tus registros.';
      }
    }

    const syncStatus = document.getElementById('file-sync-status');
    const linkBtn = document.getElementById('link-file-btn');
    const reconnectBtn = document.getElementById('reconnect-file-btn');
    const unlinkBtn = document.getElementById('unlink-file-btn');
    if (syncStatus && linkBtn && reconnectBtn && unlinkBtn) {
      if (state.fileSyncState === 'unsupported') {
        syncStatus.textContent = 'Tu navegador actual no permite vincular un archivo automático en disco (funciona en Chrome y Edge de ordenador). El guardado automático en el navegador SÍ sigue funcionando.';
        linkBtn.classList.add('hidden');
        reconnectBtn.classList.add('hidden');
        unlinkBtn.classList.add('hidden');
      } else if (state.fileSyncState === 'linked') {
        syncStatus.textContent = `Vinculado a «${state.fileName}». Cada vez que guardas un kilómetro o repostaje, se actualiza ese archivo en tu PC.`;
        linkBtn.textContent = 'Cambiar archivo vinculado (.json)';
        linkBtn.classList.remove('hidden');
        reconnectBtn.classList.add('hidden');
        unlinkBtn.classList.remove('hidden');
      } else if (state.fileSyncState === 'needs-permission') {
        syncStatus.textContent = `Archivo recordado: «${state.fileName}». Pulsa Reconectar para volver a leer o guardar cambios en él.`;
        linkBtn.textContent = 'Elegir otro archivo (.json)';
        linkBtn.classList.remove('hidden');
        reconnectBtn.classList.remove('hidden');
        unlinkBtn.classList.remove('hidden');
      } else if (state.fileSyncState === 'error') {
        syncStatus.textContent = `No se pudo acceder a «${state.fileName}» (quizá se movió o borró). Puedes reconectarlo o vincular uno nuevo.`;
        linkBtn.textContent = 'Vincular nuevo archivo (.json)';
        linkBtn.classList.remove('hidden');
        reconnectBtn.classList.remove('hidden');
        unlinkBtn.classList.remove('hidden');
      } else {
        syncStatus.textContent = 'Sin archivo vinculado. Puedes vincular un archivo .json en Documentos u OneDrive para que se actualice solo al guardar.';
        linkBtn.textContent = 'Vincular archivo automático (.json)';
        linkBtn.classList.remove('hidden');
        reconnectBtn.classList.add('hidden');
        unlinkBtn.classList.add('hidden');
      }
    }
  }

  function sanitizeMileage(item) {
    if (!item || typeof item !== 'object') return null;
    const startKm = Number(item.startKm);
    const endKm = Number(item.endKm);
    if (!item.date || !Number.isFinite(startKm) || !Number.isFinite(endKm) || endKm < startKm) return null;
    return {
      id: String(item.id || makeId()),
      date: String(item.date).slice(0, 10),
      startKm: round(startKm, 1),
      endKm: round(endKm, 1),
      note: String(item.note || ''),
    };
  }

  function sanitizeFuel(item) {
    if (!item || typeof item !== 'object') return null;
    const cost = Number(item.cost);
    if (!item.date || !Number.isFinite(cost) || cost <= 0) return null;
    const liters = item.liters !== null && item.liters !== '' && Number.isFinite(Number(item.liters)) && Number(item.liters) > 0
      ? round(Number(item.liters), 2)
      : null;
    const pricePerLiter = item.pricePerLiter !== null && item.pricePerLiter !== '' && Number.isFinite(Number(item.pricePerLiter)) && Number(item.pricePerLiter) > 0
      ? round(Number(item.pricePerLiter), 3)
      : null;
    const odometer = item.odometer !== null && item.odometer !== '' && Number.isFinite(Number(item.odometer)) && Number(item.odometer) >= 0
      ? round(Number(item.odometer), 1)
      : null;
    return {
      id: String(item.id || makeId()),
      date: String(item.date).slice(0, 10),
      type: item.type === 'adblue' ? 'adblue' : 'diesel',
      cost: round(cost, 2),
      liters,
      pricePerLiter,
      odometer,
      station: String(item.station || ''),
    };
  }

  // ===== UTILIDADES =====
  function makeId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function round(n, decimals = 2) {
    const f = Math.pow(10, decimals);
    return Math.round((n + Number.EPSILON) * f) / f;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function toISODate(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function monthKey(year, month) {
    return `${year}-${pad2(month + 1)}`;
  }

  function defaultDateForCurrentPeriod() {
    const today = new Date();
    if (today.getFullYear() === state.year && today.getMonth() === state.month) {
      return toISODate(today);
    }
    const lastDay = new Date(state.year, state.month + 1, 0).getDate();
    return `${state.year}-${pad2(state.month + 1)}-${pad2(Math.min(today.getDate(), lastDay))}`;
  }

  function formatDateES(iso) {
    if (!iso || iso.length < 10) return iso || '—';
    const [y, m, d] = iso.slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }

  function formatDateShort(iso) {
    if (!iso || iso.length < 10) return iso || '—';
    const [, m, d] = iso.slice(0, 10).split('-');
    return `${d} ${MONTHS_SHORT[Number(m) - 1]}`;
  }

  const fmtInt = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 1 });
  const fmtCurrency = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtDec2 = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtDec3 = new Intl.NumberFormat('es-ES', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

  function formatKm(val) {
    return `${fmtInt.format(round(val, 1))} km`;
  }

  function formatOdo(val) {
    return fmtInt.format(round(val, 1));
  }

  function formatEuro(val) {
    return fmtCurrency.format(round(val, 2));
  }

  function formatLiters(val) {
    return `${fmtDec2.format(val)} L`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ===== CÁLCULOS DE NEGOCIO =====
  function sortedMileage(list) {
    return [...list].sort((a, b) => a.date.localeCompare(b.date) || a.startKm - b.startKm);
  }

  function sortedFuel(list) {
    return [...list].sort((a, b) => b.date.localeCompare(a.date) || a.type.localeCompare(b.type));
  }

  function getMileageWithGaps(allList) {
    const ordered = sortedMileage(allList);
    const gapMap = new Map();
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1];
      const curr = ordered[i];
      const diff = round(curr.startKm - prev.endKm, 1);
      if (Math.abs(diff) >= 0.1) {
        gapMap.set(curr.id, { prevEnd: prev.endKm, prevDate: prev.date, diff });
      }
    }
    return { ordered, gapMap };
  }

  function computeMonthSummary(year, month) {
    const prefix = monthKey(year, month);
    const mileage = sortedMileage(state.data.mileage.filter((m) => m.date.startsWith(prefix)));
    const fuel = state.data.fuel
      .filter((f) => f.date.startsWith(prefix))
      .sort((a, b) => a.date.localeCompare(b.date));

    let totalKm = 0;
    for (const m of mileage) totalKm += (m.endKm - m.startKm);
    totalKm = round(totalKm, 1);

    const uniqueDays = new Set(mileage.map((m) => m.date)).size;
    const firstStartKm = mileage.length ? mileage[0].startKm : null;
    const lastEndKm = mileage.length ? mileage[mileage.length - 1].endKm : null;

    let dieselCost = 0;
    let dieselLiters = 0;
    let dieselCount = 0;
    let adblueCost = 0;
    let adblueLiters = 0;
    let adblueCount = 0;

    for (const f of fuel) {
      if (f.type === 'adblue') {
        adblueCost += f.cost;
        adblueCount += 1;
        if (f.liters) adblueLiters += f.liters;
      } else {
        dieselCost += f.cost;
        dieselCount += 1;
        if (f.liters) dieselLiters += f.liters;
      }
    }

    dieselCost = round(dieselCost, 2);
    dieselLiters = round(dieselLiters, 2);
    adblueCost = round(adblueCost, 2);
    adblueLiters = round(adblueLiters, 2);
    const totalCost = round(dieselCost + adblueCost, 2);

    const costPerKm = totalKm > 0 && totalCost > 0 ? round(totalCost / totalKm, 3) : null;
    const dieselConsumption = totalKm > 0 && dieselLiters > 0 ? round((dieselLiters / totalKm) * 100, 2) : null;
    const avgKmPerDay = uniqueDays > 0 ? round(totalKm / uniqueDays, 1) : null;

    return {
      year,
      month,
      prefix,
      label: `${MONTHS_ES[month]} ${year}`,
      mileage,
      fuel,
      totalKm,
      uniqueDays,
      firstStartKm,
      lastEndKm,
      dieselCost,
      dieselLiters,
      dieselCount,
      adblueCost,
      adblueLiters,
      adblueCount,
      totalCost,
      totalFuelCount: dieselCount + adblueCount,
      costPerKm,
      dieselConsumption,
      avgKmPerDay,
    };
  }

  function computeYearSummary(year) {
    const months = [];
    let totalKm = 0;
    let uniqueDays = 0;
    let dieselCost = 0;
    let dieselLiters = 0;
    let dieselCount = 0;
    let adblueCost = 0;
    let adblueLiters = 0;
    let adblueCount = 0;

    for (let m = 0; m < 12; m++) {
      const s = computeMonthSummary(year, m);
      months.push(s);
      totalKm += s.totalKm;
      uniqueDays += s.uniqueDays;
      dieselCost += s.dieselCost;
      dieselLiters += s.dieselLiters;
      dieselCount += s.dieselCount;
      adblueCost += s.adblueCost;
      adblueLiters += s.adblueLiters;
      adblueCount += s.adblueCount;
    }

    totalKm = round(totalKm, 1);
    dieselCost = round(dieselCost, 2);
    dieselLiters = round(dieselLiters, 2);
    adblueCost = round(adblueCost, 2);
    adblueLiters = round(adblueLiters, 2);
    const totalCost = round(dieselCost + adblueCost, 2);
    const costPerKm = totalKm > 0 && totalCost > 0 ? round(totalCost / totalKm, 3) : null;
    const dieselConsumption = totalKm > 0 && dieselLiters > 0 ? round((dieselLiters / totalKm) * 100, 2) : null;

    return {
      year,
      months,
      totalKm,
      uniqueDays,
      dieselCost,
      dieselLiters,
      dieselCount,
      adblueCost,
      adblueLiters,
      adblueCount,
      totalCost,
      totalFuelCount: dieselCount + adblueCount,
      costPerKm,
      dieselConsumption,
      mileage: sortedMileage(state.data.mileage.filter((x) => x.date.startsWith(`${year}-`))),
      fuel: state.data.fuel.filter((x) => x.date.startsWith(`${year}-`)).sort((a, b) => a.date.localeCompare(b.date)),
    };
  }

  function findPreviousEndKm(dateISO, excludeId = null) {
    const candidates = sortedMileage(state.data.mileage.filter((m) => m.id !== excludeId));
    let best = null;
    for (const m of candidates) {
      if (m.date <= dateISO) best = m;
    }
    return best;
  }

  function latestOdometer() {
    const ordered = sortedMileage(state.data.mileage);
    return ordered.length ? ordered[ordered.length - 1].endKm : null;
  }

  // ===== TEMA =====
  function applyTheme() {
    const pref = state.data.settings.theme || 'auto';
    if (pref === 'auto') {
      const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    } else {
      document.documentElement.dataset.theme = pref;
    }
  }

  // ===== RENDERIZADO PRINCIPAL =====
  function render() {
    applyTheme();
    updateHeader();
    updateSidebarVehicle();
    updateNavActive();
    updateSaveStatusUI();

    const summary = computeMonthSummary(state.year, state.month);

    if (state.view === 'dashboard') {
      renderDashboard(summary);
    } else if (state.view === 'mileage') {
      renderMileageView(summary);
    } else if (state.view === 'fuel') {
      renderFuelView(summary);
    } else if (state.view === 'reports') {
      renderReportsView();
    } else if (state.view === 'settings') {
      renderSettingsView();
    }
  }

  function updateHeader() {
    const meta = VIEW_META[state.view];
    document.getElementById('page-title').textContent = meta.title;
    document.getElementById('page-subtitle').textContent = meta.subtitle;

    const picker = document.getElementById('global-period-picker');
    const isAnnual = state.view === 'reports' && state.reportMode === 'annual';
    picker.classList.toggle('hidden', state.view === 'settings');
    document.getElementById('period-label').textContent = isAnnual
      ? `Año ${state.year}`
      : `${MONTHS_ES[state.month]} ${state.year}`;
    document.getElementById('prev-period-btn').setAttribute('aria-label', isAnnual ? 'Año anterior' : 'Mes anterior');
    document.getElementById('next-period-btn').setAttribute('aria-label', isAnnual ? 'Año siguiente' : 'Mes siguiente');
  }

  function updateSidebarVehicle() {
    const { plate, model, driver } = state.data.settings;
    const text = [plate, model].filter(Boolean).join(' · ') || driver || 'Sin vehículo configurado';
    document.getElementById('sidebar-vehicle').textContent = text;
  }

  function updateNavActive() {
    document.querySelectorAll('.view').forEach((el) => {
      el.classList.toggle('active', el.id === `view-${state.view}`);
    });
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === state.view);
    });
  }

  // ----- VISTA 1: RESUMEN -----
  function renderDashboard(summary) {
    document.getElementById('kpi-total-km').textContent = formatKm(summary.totalKm);
    document.getElementById('kpi-km-meta').textContent =
      summary.uniqueDays === 1 ? '1 día registrado' : `${summary.uniqueDays} días registrados`;

    document.getElementById('kpi-total-diesel').textContent = formatEuro(summary.dieselCost);
    document.getElementById('kpi-diesel-meta').textContent =
      `${summary.dieselCount} ${summary.dieselCount === 1 ? 'repostaje' : 'repostajes'}` +
      (summary.dieselLiters > 0 ? ` · ${formatLiters(summary.dieselLiters)}` : '');

    document.getElementById('kpi-total-adblue').textContent = formatEuro(summary.adblueCost);
    document.getElementById('kpi-adblue-meta').textContent =
      `${summary.adblueCount} ${summary.adblueCount === 1 ? 'repostaje' : 'repostajes'}` +
      (summary.adblueLiters > 0 ? ` · ${formatLiters(summary.adblueLiters)}` : '');

    document.getElementById('kpi-total-expense').textContent = formatEuro(summary.totalCost);
    document.getElementById('kpi-cost-per-km').textContent =
      summary.costPerKm !== null ? `Coste medio: ${fmtDec3.format(summary.costPerKm)} €/km` : 'Coste medio: — €/km';

    const lastOdo = summary.lastEndKm !== null ? summary.lastEndKm : latestOdometer();
    document.getElementById('stat-last-odo').textContent = lastOdo !== null ? formatKm(lastOdo) : '—';
    document.getElementById('stat-avg-km').textContent = summary.avgKmPerDay !== null ? `${formatKm(summary.avgKmPerDay)}/día` : '—';
    document.getElementById('stat-consumption').textContent = summary.dieselConsumption !== null ? `${fmtDec2.format(summary.dieselConsumption)} L/100km` : '—';
    const totalLiters = round(summary.dieselLiters + summary.adblueLiters, 2);
    document.getElementById('stat-liters').textContent = totalLiters > 0 ? formatLiters(totalLiters) : '—';

    renderDashboardChart(summary);
    renderRecentActivity(summary);
  }

  function renderDashboardChart(summary) {
    const container = document.getElementById('dashboard-chart');
    const subtitle = document.getElementById('chart-subtitle');

    document.querySelectorAll('[data-chart-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.chartMode === state.chartMode);
    });

    if (state.chartMode === 'daily-km') {
      subtitle.textContent = `Kilómetros recorridos por día en ${summary.label}`;
      if (!summary.mileage.length) {
        container.innerHTML = `<div class="empty-state" style="padding:28px 10px"><p>Añade días con kilómetros para ver el gráfico de ${escapeHtml(summary.label)}.</p></div>`;
        return;
      }
      const daysInMonth = new Date(summary.year, summary.month + 1, 0).getDate();
      const byDay = new Array(daysInMonth).fill(0);
      for (const m of summary.mileage) {
        const dayIdx = Number(m.date.slice(8, 10)) - 1;
        if (dayIdx >= 0 && dayIdx < daysInMonth) {
          byDay[dayIdx] += (m.endKm - m.startKm);
        }
      }
      container.innerHTML = buildBarChartSVG(
        byDay.map((v, i) => ({ label: String(i + 1), value: round(v, 1), tip: `Día ${i + 1}: ${formatKm(v)}` })),
        'var(--km)',
        (v) => `${Math.round(v)}`,
        5
      );
    } else {
      subtitle.textContent = `Gasto mensual de Diésel y AdBlue en ${state.year}`;
      const yr = computeYearSummary(state.year);
      if (yr.totalCost <= 0) {
        container.innerHTML = `<div class="empty-state" style="padding:28px 10px"><p>Aún no hay repostajes registrados en ${state.year}.</p></div>`;
        return;
      }
      container.innerHTML = buildStackedCostChartSVG(yr.months);
    }
  }

  function buildBarChartSVG(items, color, tickFmt, labelStep = 1) {
    const W = 640;
    const H = 220;
    const padL = 42;
    const padR = 12;
    const padT = 16;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxVal = Math.max(...items.map((x) => x.value), 10);
    const niceMax = Math.ceil(maxVal / 10) * 10;

    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      const val = niceMax * (1 - i / 4);
      grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1"/>`;
      grid += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="var(--text-soft)">${tickFmt(val)}</text>`;
    }

    const slot = plotW / items.length;
    const barW = Math.max(4, Math.min(26, slot * 0.68));
    let bars = '';
    items.forEach((item, i) => {
      const cx = padL + slot * i + slot / 2;
      const h = (item.value / niceMax) * plotH;
      const y = padT + plotH - h;
      if (item.value > 0) {
        bars += `<rect x="${cx - barW / 2}" y="${y}" width="${barW}" height="${Math.max(2, h)}" rx="4" fill="${color}"><title>${escapeHtml(item.tip)}</title></rect>`;
      }
      if (i === 0 || (i + 1) % labelStep === 0 || i === items.length - 1) {
        bars += `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--text-soft)">${escapeHtml(item.label)}</text>`;
      }
    });

    return `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de kilómetros diarios">${grid}${bars}</svg>`;
  }

  function buildStackedCostChartSVG(months) {
    const W = 640;
    const H = 220;
    const padL = 48;
    const padR = 12;
    const padT = 16;
    const padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxVal = Math.max(...months.map((m) => m.totalCost), 50);
    const niceMax = Math.ceil(maxVal / 50) * 50;

    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + (plotH * i) / 4;
      const val = niceMax * (1 - i / 4);
      grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1"/>`;
      grid += `<text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="var(--text-soft)">${Math.round(val)}€</text>`;
    }

    const slot = plotW / 12;
    const barW = Math.min(30, slot * 0.62);
    let bars = '';
    months.forEach((m, i) => {
      const cx = padL + slot * i + slot / 2;
      const dH = (m.dieselCost / niceMax) * plotH;
      const aH = (m.adblueCost / niceMax) * plotH;
      const dY = padT + plotH - dH;
      const aY = dY - aH;
      if (m.dieselCost > 0) {
        bars += `<rect x="${cx - barW / 2}" y="${dY}" width="${barW}" height="${Math.max(2, dH)}" rx="3" fill="var(--diesel)"><title>${MONTHS_ES[i]} — Diésel: ${formatEuro(m.dieselCost)}</title></rect>`;
      }
      if (m.adblueCost > 0) {
        bars += `<rect x="${cx - barW / 2}" y="${aY}" width="${barW}" height="${Math.max(2, aH)}" rx="3" fill="var(--adblue)"><title>${MONTHS_ES[i]} — AdBlue: ${formatEuro(m.adblueCost)}</title></rect>`;
      }
      bars += `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="11" fill="var(--text-soft)">${MONTHS_SHORT[i]}</text>`;
    });

    return `
      <svg class="chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de gastos mensuales de diésel y AdBlue">${grid}${bars}</svg>
      <div class="chart-legend">
        <span><i class="legend-dot" style="background:var(--diesel)"></i>Diésel</span>
        <span><i class="legend-dot" style="background:var(--adblue)"></i>AdBlue</span>
      </div>
    `;
  }

  function renderRecentActivity(summary) {
    const container = document.getElementById('recent-list');
    const events = [
      ...summary.mileage.map((m) => ({
        kind: 'km',
        date: m.date,
        id: m.id,
        title: `${formatOdo(m.startKm)} → ${formatOdo(m.endKm)} km`,
        meta: `${formatDateES(m.date)}${m.note ? ` · ${m.note}` : ''}`,
        value: `+${formatKm(m.endKm - m.startKm)}`,
        color: 'var(--km)',
      })),
      ...summary.fuel.map((f) => ({
        kind: f.type,
        date: f.date,
        id: f.id,
        title: f.type === 'adblue' ? 'Repostaje AdBlue' : 'Repostaje Diésel',
        meta: `${formatDateES(f.date)}${f.liters ? ` · ${formatLiters(f.liters)}` : ''}${f.station ? ` · ${f.station}` : ''}`,
        value: formatEuro(f.cost),
        color: f.type === 'adblue' ? 'var(--adblue-dark)' : 'var(--diesel-dark)',
      })),
    ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);

    if (!events.length) {
      const hasAnyData = state.data.mileage.length > 0 || state.data.fuel.length > 0;
      container.innerHTML = `
        <div class="empty-state" style="padding:24px 12px">
          <h3>Sin registros en ${escapeHtml(summary.label)}</h3>
          <p>Empieza anotando los kilómetros de salida y llegada de hoy o un repostaje de diésel o AdBlue.</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary" data-action="open-km-modal">+ Registrar día km</button>
            ${!hasAnyData ? '<button type="button" class="btn btn-outline" data-action="load-demo">Cargar datos de ejemplo</button>' : ''}
          </div>
        </div>`;
      return;
    }

    container.innerHTML = events.map((e) => `
      <div class="activity-item" role="button" tabindex="0" data-edit-kind="${e.kind}" data-edit-id="${escapeHtml(e.id)}">
        <div class="activity-left">
          <div class="activity-dot ${e.kind}">${e.kind === 'km' ? 'KM' : (e.kind === 'adblue' ? 'AB' : 'D')}</div>
          <div class="activity-info">
            <div class="activity-title">${escapeHtml(e.title)}</div>
            <div class="activity-meta">${escapeHtml(e.meta)}</div>
          </div>
        </div>
        <div class="activity-right">
          <div class="activity-value" style="color:${e.color}">${escapeHtml(e.value)}</div>
          <span class="activity-edit-hint">Editar</span>
        </div>
      </div>
    `).join('');
  }

  // ----- VISTA 2: KILÓMETROS DIARIOS -----
  function renderMileageView(summary) {
    document.getElementById('mileage-pill-total').textContent = formatKm(summary.totalKm);
    document.getElementById('mileage-pill-days').textContent =
      summary.uniqueDays === 1 ? '1 día' : `${summary.uniqueDays} días`;
    document.getElementById('mileage-pill-range').textContent =
      summary.firstStartKm !== null
        ? `Inicio ${formatOdo(summary.firstStartKm)} · Fin ${formatOdo(summary.lastEndKm)}`
        : 'Inicio — · Fin —';

    const bulkBtn = document.getElementById('toggle-bulk-edit-btn');
    if (bulkBtn) {
      bulkBtn.classList.toggle('hidden', !summary.mileage.length && !state.bulkEditMode);
      bulkBtn.textContent = state.bulkEditMode ? 'Salir de edición' : 'Editar días';
      bulkBtn.classList.toggle('btn-primary', state.bulkEditMode);
      bulkBtn.classList.toggle('btn-outline', !state.bulkEditMode);
    }

    const wrap = document.getElementById('mileage-list-wrap');
    if (state.bulkEditMode) {
      renderMileageBulkEditor(wrap, summary);
      return;
    }

    if (!summary.mileage.length) {
      wrap.innerHTML = `
        <div class="empty-state">
          <h3>No hay kilómetros en ${escapeHtml(summary.label)}</h3>
          <p>Registra los kilómetros de salida y de llegada cada día; la app calculará el recorrido diario y el total mensual.</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-primary" data-action="open-km-modal">+ Registrar primer día</button>
          </div>
        </div>`;
      return;
    }

    const { gapMap } = getMileageWithGaps(state.data.mileage);
    const rows = [...summary.mileage].reverse(); // Más recientes primero

    const desktopRows = rows.map((m) => {
      const diff = round(m.endKm - m.startKm, 1);
      const gap = gapMap.get(m.id);
      const warn = gap
        ? `<span class="warn-chip" title="Diferencia de ${formatKm(gap.diff)} respecto al último registro anterior (${formatOdo(gap.prevEnd)} km el ${formatDateES(gap.prevDate)})">!</span>`
        : '';
      return `
        <tr class="editable-row" data-edit-kind="km" data-edit-id="${escapeHtml(m.id)}" title="Pulsa para editar este día">
          <td><strong>${formatDateES(m.date)}</strong></td>
          <td class="num">${formatOdo(m.startKm)} km${warn}</td>
          <td class="num">${formatOdo(m.endKm)} km</td>
          <td class="num"><span class="km-diff-badge">+${formatKm(diff)}</span></td>
          <td>${m.note ? escapeHtml(m.note) : '<span style="color:var(--text-soft)">—</span>'}</td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn-table" data-edit-kind="km" data-edit-id="${escapeHtml(m.id)}">Editar</button>
              <button type="button" class="btn-table del" data-delete-kind="km" data-delete-id="${escapeHtml(m.id)}">Borrar</button>
            </div>
          </td>
        </tr>`;
    }).join('');

    const mobileCards = rows.map((m) => {
      const diff = round(m.endKm - m.startKm, 1);
      const gap = gapMap.get(m.id);
      return `
        <div class="m-card editable-row" data-edit-kind="km" data-edit-id="${escapeHtml(m.id)}">
          <div class="m-card-top">
            <span class="m-card-date">${formatDateES(m.date)}</span>
            <span class="km-diff-badge">+${formatKm(diff)}</span>
          </div>
          <div class="m-card-row">
            <span>Salida: <strong>${formatOdo(m.startKm)} km</strong></span>
            <span>Llegada: <strong>${formatOdo(m.endKm)} km</strong></span>
          </div>
          ${gap ? `<div class="form-hint warn">Salto de ${formatKm(gap.diff)} respecto al día anterior (${formatOdo(gap.prevEnd)} km).</div>` : ''}
          ${m.note ? `<div class="m-card-row"><span>${escapeHtml(m.note)}</span></div>` : ''}
          <div class="m-card-actions">
            <button type="button" class="btn-table" data-edit-kind="km" data-edit-id="${escapeHtml(m.id)}">Editar</button>
            <button type="button" class="btn-table del" data-delete-kind="km" data-delete-id="${escapeHtml(m.id)}">Borrar</button>
          </div>
        </div>`;
    }).join('');

    wrap.innerHTML = `
      <div class="table-scroll desktop-table">
        <table class="data-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th class="num">Km salida</th>
              <th class="num">Km llegada</th>
              <th class="num">Km día</th>
              <th>Ruta / Nota</th>
              <th class="num">Acciones</th>
            </tr>
          </thead>
          <tbody>${desktopRows}</tbody>
          <tfoot>
            <tr>
              <td colspan="3">Total ${escapeHtml(summary.label)} (${summary.uniqueDays} ${summary.uniqueDays === 1 ? 'día' : 'días'})</td>
              <td class="num">${formatKm(summary.totalKm)}</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div class="mobile-cards">${mobileCards}</div>
    `;
  }

  function enterBulkEdit() {
    const summary = computeMonthSummary(state.year, state.month);
    state.bulkDraft = summary.mileage.map((m) => ({
      id: m.id,
      date: m.date,
      startKm: String(m.startKm),
      endKm: String(m.endKm),
      note: m.note || '',
      isNew: false,
      deleted: false,
    }));
    state.bulkEditMode = true;
    renderMileageView(summary);
  }

  function cancelBulkEdit() {
    state.bulkEditMode = false;
    state.bulkDraft = [];
    renderMileageView(computeMonthSummary(state.year, state.month));
  }

  function addBulkDraftRow() {
    const active = state.bulkDraft.filter((r) => !r.deleted);
    const last = active.length ? active[active.length - 1] : null;
    const prevOdo = last && Number.isFinite(parseFloat(last.endKm)) ? last.endKm : (latestOdometer() ?? '');
    let nextDate = defaultDateForCurrentPeriod();
    if (last && last.date) {
      const shifted = shiftISODate(last.date, 1);
      if (shifted.startsWith(monthKey(state.year, state.month))) {
        nextDate = shifted;
      }
    }
    state.bulkDraft.push({
      id: makeId(),
      date: nextDate,
      startKm: prevOdo === '' ? '' : String(prevOdo),
      endKm: '',
      note: '',
      isNew: true,
      deleted: false,
    });
    renderMileageBulkEditor(document.getElementById('mileage-list-wrap'), computeMonthSummary(state.year, state.month));
  }

  function shiftISODate(iso, deltaDays) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    dt.setDate(dt.getDate() + deltaDays);
    return toISODate(dt);
  }

  function calcBulkDraftTotals() {
    let totalKm = 0;
    const days = new Set();
    for (const r of state.bulkDraft) {
      if (r.deleted) continue;
      const s = parseFloat(r.startKm);
      const e = parseFloat(r.endKm);
      if (Number.isFinite(s) && Number.isFinite(e) && e >= s) {
        totalKm += (e - s);
      }
      if (r.date) days.add(r.date);
    }
    return { totalKm: round(totalKm, 1), days: days.size };
  }

  function renderMileageBulkEditor(wrap, summary) {
    const activeRows = state.bulkDraft.filter((r) => !r.deleted);
    const totals = calcBulkDraftTotals();

    const desktopRows = activeRows.map((r) => {
      const s = parseFloat(r.startKm);
      const e = parseFloat(r.endKm);
      const validPair = Number.isFinite(s) && Number.isFinite(e) && s >= 0 && e >= s;
      const diffLabel = validPair ? `+${formatKm(round(e - s, 1))}` : '—';
      const invalidEnd = r.endKm !== '' && (!Number.isFinite(e) || (Number.isFinite(s) && e < s));
      return `
        <tr data-bulk-row="${escapeHtml(r.id)}">
          <td><input type="date" class="bulk-input bulk-input-date" data-bulk-field="date" value="${escapeHtml(r.date)}"></td>
          <td><input type="number" step="0.1" min="0" inputmode="decimal" class="bulk-input num" data-bulk-field="startKm" value="${escapeHtml(r.startKm)}" placeholder="Salida"></td>
          <td><input type="number" step="0.1" min="0" inputmode="decimal" class="bulk-input num${invalidEnd ? ' is-invalid' : ''}" data-bulk-field="endKm" value="${escapeHtml(r.endKm)}" placeholder="Llegada"></td>
          <td class="num"><span class="km-diff-badge" data-bulk-diff="${escapeHtml(r.id)}">${diffLabel}</span></td>
          <td><input type="text" class="bulk-input bulk-input-note" data-bulk-field="note" value="${escapeHtml(r.note)}" placeholder="Ruta o nota"></td>
          <td class="num">
            <button type="button" class="btn-table del" data-bulk-remove="${escapeHtml(r.id)}">Quitar</button>
          </td>
        </tr>`;
    }).join('');

    const mobileCards = activeRows.map((r) => {
      const s = parseFloat(r.startKm);
      const e = parseFloat(r.endKm);
      const validPair = Number.isFinite(s) && Number.isFinite(e) && s >= 0 && e >= s;
      const diffLabel = validPair ? `+${formatKm(round(e - s, 1))}` : '—';
      const invalidEnd = r.endKm !== '' && (!Number.isFinite(e) || (Number.isFinite(s) && e < s));
      return `
        <div class="bulk-card" data-bulk-row="${escapeHtml(r.id)}">
          <div class="bulk-card-head">
            <input type="date" class="bulk-input bulk-input-date" data-bulk-field="date" value="${escapeHtml(r.date)}" style="max-width:170px">
            <span class="km-diff-badge" data-bulk-diff="${escapeHtml(r.id)}">${diffLabel}</span>
          </div>
          <div class="bulk-card-grid">
            <label>Km salida
              <input type="number" step="0.1" min="0" inputmode="decimal" class="bulk-input" data-bulk-field="startKm" value="${escapeHtml(r.startKm)}">
            </label>
            <label>Km llegada
              <input type="number" step="0.1" min="0" inputmode="decimal" class="bulk-input${invalidEnd ? ' is-invalid' : ''}" data-bulk-field="endKm" value="${escapeHtml(r.endKm)}">
            </label>
          </div>
          <label>Ruta / Nota
            <input type="text" class="bulk-input" data-bulk-field="note" value="${escapeHtml(r.note)}" placeholder="Ruta o nota">
          </label>
          <div class="m-card-actions">
            <button type="button" class="btn-table del" data-bulk-remove="${escapeHtml(r.id)}">Quitar día</button>
          </div>
        </div>`;
    }).join('');

    wrap.innerHTML = `
      <div class="bulk-bar">
        <span class="bulk-bar-text">Editando días de ${escapeHtml(summary.label)} · Total provisional: <strong id="bulk-total-km">${formatKm(totals.totalKm)}</strong> (<span id="bulk-total-days">${totals.days}</span> días)</span>
        <div class="bulk-bar-actions">
          <button type="button" class="btn btn-outline" data-action="bulk-add-row">+ Añadir día</button>
          <button type="button" class="btn btn-ghost" data-action="bulk-cancel">Cancelar</button>
          <button type="button" class="btn btn-primary" data-action="bulk-save">Guardar cambios</button>
        </div>
      </div>
      ${activeRows.length ? `
        <div class="table-scroll desktop-table">
          <table class="data-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th class="num">Km salida</th>
                <th class="num">Km llegada</th>
                <th class="num">Km día</th>
                <th>Ruta / Nota</th>
                <th class="num"></th>
              </tr>
            </thead>
            <tbody>${desktopRows}</tbody>
          </table>
        </div>
        <div class="mobile-cards">${mobileCards}</div>
      ` : `
        <div class="empty-state" style="padding:28px 16px">
          <p>No quedan días en la lista. Pulsa <strong>«+ Añadir día»</strong> o <strong>«Guardar cambios»</strong> para aplicar los borrados.</p>
        </div>
      `}
    `;
  }

  function updateBulkDraftTotalsUI() {
    const totals = calcBulkDraftTotals();
    const totalEl = document.getElementById('bulk-total-km');
    const daysEl = document.getElementById('bulk-total-days');
    if (totalEl) totalEl.textContent = formatKm(totals.totalKm);
    if (daysEl) daysEl.textContent = String(totals.days);
  }

  function saveBulkEdit() {
    const deletedIds = new Set(state.bulkDraft.filter((r) => r.deleted && !r.isNew).map((r) => r.id));
    const active = state.bulkDraft.filter((r) => !r.deleted);
    const validated = [];

    for (const r of active) {
      const startKm = parseFloat(r.startKm);
      const endKm = parseFloat(r.endKm);
      if (!r.date) {
        showToast('Hay un día sin fecha. Revisa las filas antes de guardar.');
        return;
      }
      if (!Number.isFinite(startKm) || startKm < 0 || !Number.isFinite(endKm) || endKm < 0) {
        showToast(`Revisa los kilómetros del ${formatDateES(r.date)}.`);
        return;
      }
      if (endKm < startKm) {
        showToast(`El ${formatDateES(r.date)}, los km de llegada son menores que los de salida.`);
        return;
      }
      validated.push({
        id: r.id,
        date: r.date.slice(0, 10),
        startKm: round(startKm, 1),
        endKm: round(endKm, 1),
        note: String(r.note || '').trim(),
      });
    }

    const updatedMap = new Map(validated.map((x) => [x.id, x]));
    const nextMileage = state.data.mileage
      .filter((m) => !deletedIds.has(m.id))
      .map((m) => updatedMap.has(m.id) ? updatedMap.get(m.id) : m);

    const existingIds = new Set(nextMileage.map((m) => m.id));
    for (const v of validated) {
      if (!existingIds.has(v.id)) nextMileage.push(v);
    }

    state.data.mileage = nextMileage;
    state.bulkEditMode = false;
    state.bulkDraft = [];
    saveData();
    showToast('Cambios guardados en los días.');
    render();
  }

  // ----- VISTA 3: REPOSTAJES -----
  function renderFuelView(summary) {
    document.querySelectorAll('[data-fuel-filter]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.fuelFilter === state.fuelFilter);
    });

    document.getElementById('fuel-summary-diesel').textContent = formatEuro(summary.dieselCost);
    document.getElementById('fuel-summary-diesel-liters').textContent =
      summary.dieselLiters > 0 ? `${formatLiters(summary.dieselLiters)} · ${summary.dieselCount} rep.` : `${summary.dieselCount} repostajes`;

    document.getElementById('fuel-summary-adblue').textContent = formatEuro(summary.adblueCost);
    document.getElementById('fuel-summary-adblue-liters').textContent =
      summary.adblueLiters > 0 ? `${formatLiters(summary.adblueLiters)} · ${summary.adblueCount} rep.` : `${summary.adblueCount} repostajes`;

    document.getElementById('fuel-summary-total').textContent = formatEuro(summary.totalCost);
    document.getElementById('fuel-summary-count').textContent =
      summary.totalFuelCount === 1 ? '1 repostaje' : `${summary.totalFuelCount} repostajes`;

    const filtered = sortedFuel(
      state.fuelFilter === 'all' ? summary.fuel : summary.fuel.filter((f) => f.type === state.fuelFilter)
    );
    const wrap = document.getElementById('fuel-list-wrap');

    if (!filtered.length) {
      const typeText = state.fuelFilter === 'diesel' ? 'de diésel' : state.fuelFilter === 'adblue' ? 'de AdBlue' : '';
      wrap.innerHTML = `
        <div class="empty-state">
          <h3>Sin repostajes ${typeText} en ${escapeHtml(summary.label)}</h3>
          <p>Guarda el precio total de cada ticket de diésel o AdBlue. Opcionalmente puedes anotar litros, €/L, odómetro y estación.</p>
          <div class="empty-actions">
            <button type="button" class="btn btn-diesel" data-action="open-fuel-modal" data-fuel-type="diesel">+ Repostaje Diésel</button>
            <button type="button" class="btn btn-adblue" data-action="open-fuel-modal" data-fuel-type="adblue">+ Repostaje AdBlue</button>
          </div>
        </div>`;
      return;
    }

    const filteredTotal = round(filtered.reduce((acc, f) => acc + f.cost, 0), 2);
    const filteredLiters = round(filtered.reduce((acc, f) => acc + (f.liters || 0), 0), 2);

    const desktopRows = filtered.map((f) => `
      <tr>
        <td><strong>${formatDateES(f.date)}</strong></td>
        <td><span class="fuel-tag ${f.type}">${f.type === 'adblue' ? 'AdBlue' : 'Diésel'}</span></td>
        <td class="num">${f.liters !== null ? formatLiters(f.liters) : '—'}</td>
        <td class="num">${f.pricePerLiter !== null ? `${fmtDec3.format(f.pricePerLiter)} €/L` : '—'}</td>
        <td class="num"><strong>${formatEuro(f.cost)}</strong></td>
        <td class="num">${f.odometer !== null ? `${formatOdo(f.odometer)} km` : '—'}</td>
        <td>${f.station ? escapeHtml(f.station) : '<span style="color:var(--text-soft)">—</span>'}</td>
        <td>
          <div class="row-actions">
            <button type="button" class="btn-table" data-edit-kind="${f.type}" data-edit-id="${escapeHtml(f.id)}">Editar</button>
            <button type="button" class="btn-table del" data-delete-kind="fuel" data-delete-id="${escapeHtml(f.id)}">Borrar</button>
          </div>
        </td>
      </tr>
    `).join('');

    const mobileCards = filtered.map((f) => `
      <div class="m-card">
        <div class="m-card-top">
          <div>
            <span class="m-card-date">${formatDateES(f.date)}</span>
            <span class="fuel-tag ${f.type}" style="margin-left:6px">${f.type === 'adblue' ? 'AdBlue' : 'Diésel'}</span>
          </div>
          <strong class="tabular" style="font-size:1rem">${formatEuro(f.cost)}</strong>
        </div>
        <div class="m-card-row">
          <span>${f.liters !== null ? formatLiters(f.liters) : 'Litros —'}${f.pricePerLiter !== null ? ` · ${fmtDec3.format(f.pricePerLiter)} €/L` : ''}</span>
          <span>${f.odometer !== null ? `${formatOdo(f.odometer)} km` : ''}</span>
        </div>
        ${f.station ? `<div class="m-card-row"><span>${escapeHtml(f.station)}</span></div>` : ''}
        <div class="m-card-actions">
          <button type="button" class="btn-table" data-edit-kind="${f.type}" data-edit-id="${escapeHtml(f.id)}">Editar</button>
          <button type="button" class="btn-table del" data-delete-kind="fuel" data-delete-id="${escapeHtml(f.id)}">Borrar</button>
        </div>
      </div>
    `).join('');

    wrap.innerHTML = `
      <div class="table-scroll desktop-table">
        <table class="data-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Tipo</th>
              <th class="num">Litros</th>
              <th class="num">€/L</th>
              <th class="num">Importe</th>
              <th class="num">Odómetro</th>
              <th>Estación / Nota</th>
              <th class="num">Acciones</th>
            </tr>
          </thead>
          <tbody>${desktopRows}</tbody>
          <tfoot>
            <tr>
              <td colspan="2">Total mostrado (${filtered.length} ${filtered.length === 1 ? 'repostaje' : 'repostajes'})</td>
              <td class="num">${filteredLiters > 0 ? formatLiters(filteredLiters) : '—'}</td>
              <td></td>
              <td class="num">${formatEuro(filteredTotal)}</td>
              <td colspan="3"></td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div class="mobile-cards">${mobileCards}</div>
    `;
  }

  // ----- VISTA 4: INFORMES -----
  function renderReportsView() {
    document.querySelectorAll('[data-report-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.reportMode === state.reportMode);
    });

    const preview = document.getElementById('report-preview');
    if (state.reportMode === 'monthly') {
      const s = computeMonthSummary(state.year, state.month);
      preview.innerHTML = buildMonthlyReportHTML(s);
    } else {
      const yr = computeYearSummary(state.year);
      preview.innerHTML = buildAnnualReportHTML(yr);
    }
  }

  function buildMonthlyReportHTML(s) {
    const kmTable = s.mileage.length
      ? `
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th class="num">Km salida</th>
                <th class="num">Km llegada</th>
                <th class="num">Km recorridos</th>
                <th>Ruta / Nota</th>
                <th class="num">Acción</th>
              </tr>
            </thead>
            <tbody>
              ${s.mileage.map((m) => `
                <tr class="editable-row" data-edit-kind="km" data-edit-id="${escapeHtml(m.id)}" title="Pulsa para editar este día">
                  <td>${formatDateES(m.date)}</td>
                  <td class="num">${formatOdo(m.startKm)} km</td>
                  <td class="num">${formatOdo(m.endKm)} km</td>
                  <td class="num"><strong>${formatKm(m.endKm - m.startKm)}</strong></td>
                  <td>${m.note ? escapeHtml(m.note) : '—'}</td>
                  <td class="num"><button type="button" class="btn-table" data-edit-kind="km" data-edit-id="${escapeHtml(m.id)}">Editar</button></td>
                </tr>`).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="3">Total kilómetros del mes (${s.uniqueDays} días)</td>
                <td class="num">${formatKm(s.totalKm)}</td>
                <td colspan="2"></td>
              </tr>
            </tfoot>
          </table>
        </div>`
      : `<div class="empty-state" style="padding:22px"><p>Sin registros de kilómetros en ${escapeHtml(s.label)}.</p></div>`;

    const fuelTable = s.fuel.length
      ? `
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Tipo</th>
                <th class="num">Litros</th>
                <th class="num">€/L</th>
                <th class="num">Importe</th>
                <th>Estación / Nota</th>
                <th class="num">Acción</th>
              </tr>
            </thead>
            <tbody>
              ${s.fuel.map((f) => `
                <tr class="editable-row" data-edit-kind="${f.type}" data-edit-id="${escapeHtml(f.id)}" title="Pulsa para editar este repostaje">
                  <td>${formatDateES(f.date)}</td>
                  <td><span class="fuel-tag ${f.type}">${f.type === 'adblue' ? 'AdBlue' : 'Diésel'}</span></td>
                  <td class="num">${f.liters !== null ? formatLiters(f.liters) : '—'}</td>
                  <td class="num">${f.pricePerLiter !== null ? `${fmtDec3.format(f.pricePerLiter)} €` : '—'}</td>
                  <td class="num"><strong>${formatEuro(f.cost)}</strong></td>
                  <td>${f.station ? escapeHtml(f.station) : '—'}</td>
                  <td class="num"><button type="button" class="btn-table" data-edit-kind="${f.type}" data-edit-id="${escapeHtml(f.id)}">Editar</button></td>
                </tr>`).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td colspan="4">Total Diésel</td>
                <td class="num">${formatEuro(s.dieselCost)}</td>
                <td colspan="2">${s.dieselLiters > 0 ? formatLiters(s.dieselLiters) : ''}</td>
              </tr>
              <tr>
                <td colspan="4">Total AdBlue</td>
                <td class="num">${formatEuro(s.adblueCost)}</td>
                <td colspan="2">${s.adblueLiters > 0 ? formatLiters(s.adblueLiters) : ''}</td>
              </tr>
              <tr>
                <td colspan="4">TOTAL GASTOS DEL MES</td>
                <td class="num">${formatEuro(s.totalCost)}</td>
                <td colspan="2"></td>
              </tr>
            </tfoot>
          </table>
        </div>`
      : `<div class="empty-state" style="padding:22px"><p>Sin repostajes en ${escapeHtml(s.label)}.</p></div>`;

    return `
      <div class="report-section">
        <div class="report-summary-grid">
          <div class="kpi-card kpi-km">
            <span class="kpi-label">Kilómetros totales</span>
            <p class="kpi-value">${formatKm(s.totalKm)}</p>
            <p class="kpi-meta">${s.uniqueDays} ${s.uniqueDays === 1 ? 'día' : 'días'}${s.firstStartKm !== null ? ` · ${formatOdo(s.firstStartKm)} → ${formatOdo(s.lastEndKm)}` : ''}</p>
          </div>
          <div class="kpi-card kpi-diesel">
            <span class="kpi-label">Gastos de diésel total</span>
            <p class="kpi-value">${formatEuro(s.dieselCost)}</p>
            <p class="kpi-meta">${s.dieselCount} rep.${s.dieselLiters > 0 ? ` · ${formatLiters(s.dieselLiters)}` : ''}</p>
          </div>
          <div class="kpi-card kpi-adblue">
            <span class="kpi-label">Gastos de AdBlue total</span>
            <p class="kpi-value">${formatEuro(s.adblueCost)}</p>
            <p class="kpi-meta">${s.adblueCount} rep.${s.adblueLiters > 0 ? ` · ${formatLiters(s.adblueLiters)}` : ''}</p>
          </div>
          <div class="kpi-card kpi-total">
            <span class="kpi-label">Total gastos</span>
            <p class="kpi-value">${formatEuro(s.totalCost)}</p>
            <p class="kpi-meta">${s.costPerKm !== null ? `${fmtDec3.format(s.costPerKm)} €/km` : '— €/km'}</p>
          </div>
        </div>

        <article class="card table-card">
          <h3 class="report-block-title">Detalle de kilómetros — ${escapeHtml(s.label)}</h3>
          ${kmTable}
        </article>

        <article class="card table-card">
          <h3 class="report-block-title">Detalle de repostajes (Diésel y AdBlue) — ${escapeHtml(s.label)}</h3>
          ${fuelTable}
        </article>
      </div>
    `;
  }

  function buildAnnualReportHTML(yr) {
    const rows = yr.months.map((m) => `
      <tr>
        <td><strong>${MONTHS_ES[m.month]}</strong></td>
        <td class="num">${m.uniqueDays}</td>
        <td class="num">${formatKm(m.totalKm)}</td>
        <td class="num">${formatEuro(m.dieselCost)}</td>
        <td class="num">${m.dieselLiters > 0 ? formatLiters(m.dieselLiters) : '—'}</td>
        <td class="num">${formatEuro(m.adblueCost)}</td>
        <td class="num">${m.adblueLiters > 0 ? formatLiters(m.adblueLiters) : '—'}</td>
        <td class="num"><strong>${formatEuro(m.totalCost)}</strong></td>
        <td class="num">${m.costPerKm !== null ? `${fmtDec3.format(m.costPerKm)} €` : '—'}</td>
      </tr>
    `).join('');

    return `
      <div class="report-section">
        <div class="report-summary-grid">
          <div class="kpi-card kpi-km">
            <span class="kpi-label">Kilómetros año ${yr.year}</span>
            <p class="kpi-value">${formatKm(yr.totalKm)}</p>
            <p class="kpi-meta">${yr.uniqueDays} días registrados</p>
          </div>
          <div class="kpi-card kpi-diesel">
            <span class="kpi-label">Diésel anual</span>
            <p class="kpi-value">${formatEuro(yr.dieselCost)}</p>
            <p class="kpi-meta">${yr.dieselLiters > 0 ? formatLiters(yr.dieselLiters) : `${yr.dieselCount} repostajes`}</p>
          </div>
          <div class="kpi-card kpi-adblue">
            <span class="kpi-label">AdBlue anual</span>
            <p class="kpi-value">${formatEuro(yr.adblueCost)}</p>
            <p class="kpi-meta">${yr.adblueLiters > 0 ? formatLiters(yr.adblueLiters) : `${yr.adblueCount} repostajes`}</p>
          </div>
          <div class="kpi-card kpi-total">
            <span class="kpi-label">Total gastos ${yr.year}</span>
            <p class="kpi-value">${formatEuro(yr.totalCost)}</p>
            <p class="kpi-meta">${yr.costPerKm !== null ? `${fmtDec3.format(yr.costPerKm)} €/km` : '— €/km'}</p>
          </div>
        </div>

        <article class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Evolución de gastos ${yr.year}</h3>
              <p class="card-sub">Comparativa mensual entre Diésel y AdBlue</p>
            </div>
          </div>
          ${buildStackedCostChartSVG(yr.months)}
        </article>

        <article class="card table-card">
          <h3 class="report-block-title">Resumen por meses — Año ${yr.year}</h3>
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Mes</th>
                  <th class="num">Días</th>
                  <th class="num">Km totales</th>
                  <th class="num">Diésel (€)</th>
                  <th class="num">Diésel (L)</th>
                  <th class="num">AdBlue (€)</th>
                  <th class="num">AdBlue (L)</th>
                  <th class="num">Total (€)</th>
                  <th class="num">€/km</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
              <tfoot>
                <tr>
                  <td>TOTAL ${yr.year}</td>
                  <td class="num">${yr.uniqueDays}</td>
                  <td class="num">${formatKm(yr.totalKm)}</td>
                  <td class="num">${formatEuro(yr.dieselCost)}</td>
                  <td class="num">${yr.dieselLiters > 0 ? formatLiters(yr.dieselLiters) : '—'}</td>
                  <td class="num">${formatEuro(yr.adblueCost)}</td>
                  <td class="num">${yr.adblueLiters > 0 ? formatLiters(yr.adblueLiters) : '—'}</td>
                  <td class="num">${formatEuro(yr.totalCost)}</td>
                  <td class="num">${yr.costPerKm !== null ? `${fmtDec3.format(yr.costPerKm)} €` : '—'}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </article>
      </div>
    `;
  }

  // ----- VISTA 5: AJUSTES -----
  function renderSettingsView() {
    const cfg = state.data.settings;
    document.getElementById('cfg-company').value = cfg.company || '';
    document.getElementById('cfg-driver').value = cfg.driver || '';
    document.getElementById('cfg-plate').value = cfg.plate || '';
    document.getElementById('cfg-model').value = cfg.model || '';
    document.getElementById('cfg-csv-format').value = cfg.csvFormat || 'es';
    document.getElementById('cfg-theme').value = cfg.theme || 'auto';
  }

  // ===== MODALES =====
  function openKmModal(editId = null) {
    const modal = document.getElementById('km-modal');
    const errorEl = document.getElementById('km-form-error');
    const deleteBtn = document.getElementById('km-delete-btn');
    errorEl.classList.add('hidden');
    state.kmStartEdited = false;

    if (editId) {
      const item = state.data.mileage.find((m) => m.id === editId);
      if (!item) return;
      document.getElementById('km-modal-title').textContent = 'Editar día';
      document.getElementById('km-submit-btn').textContent = 'Guardar cambios';
      document.getElementById('km-id').value = item.id;
      document.getElementById('km-date').value = item.date;
      document.getElementById('km-start').value = item.startKm;
      document.getElementById('km-end').value = item.endKm;
      document.getElementById('km-note').value = item.note || '';
      deleteBtn.classList.remove('hidden');
      state.kmStartEdited = true;
    } else {
      const dateStr = defaultDateForCurrentPeriod();
      const prev = findPreviousEndKm(dateStr);
      document.getElementById('km-modal-title').textContent = 'Registrar kilómetros del día';
      document.getElementById('km-submit-btn').textContent = 'Guardar';
      document.getElementById('km-id').value = '';
      document.getElementById('km-date').value = dateStr;
      document.getElementById('km-start').value = prev ? prev.endKm : '';
      document.getElementById('km-end').value = '';
      document.getElementById('km-note').value = '';
      deleteBtn.classList.add('hidden');
    }

    updateKmPreview();
    modal.showModal();
    setTimeout(() => {
      const target = document.getElementById(document.getElementById('km-start').value ? 'km-end' : 'km-start');
      target.focus();
    }, 30);
  }

  function updateKmPreview() {
    const id = document.getElementById('km-id').value || null;
    const dateVal = document.getElementById('km-date').value;
    const startVal = parseFloat(document.getElementById('km-start').value);
    const endVal = parseFloat(document.getElementById('km-end').value);
    const preview = document.getElementById('km-diff-preview');
    const hint = document.getElementById('km-continuity-hint');

    if (Number.isFinite(startVal) && Number.isFinite(endVal)) {
      const diff = round(endVal - startVal, 1);
      if (diff >= 0) {
        preview.textContent = `+${formatKm(diff)}`;
        preview.style.color = '';
      } else {
        preview.textContent = `${formatKm(diff)} (revisa los valores)`;
        preview.style.color = 'var(--danger)';
      }
    } else {
      preview.textContent = '—';
      preview.style.color = '';
    }

    hint.className = 'form-hint hidden';
    if (dateVal && Number.isFinite(startVal)) {
      const prev = findPreviousEndKm(dateVal, id);
      if (prev) {
        const gap = round(startVal - prev.endKm, 1);
        if (Math.abs(gap) >= 0.1) {
          hint.textContent = `Aviso: el último día registrado (${formatDateES(prev.date)}) terminó en ${formatOdo(prev.endKm)} km (diferencia de ${gap > 0 ? '+' : ''}${formatKm(gap)}). Puedes guardarlo igual si hubo trayectos no registrados.`;
          hint.className = 'form-hint warn';
        }
      }
    }
  }

  function handleKmSubmit(e) {
    e.preventDefault();
    const errorEl = document.getElementById('km-form-error');
    const id = document.getElementById('km-id').value || makeId();
    const date = document.getElementById('km-date').value;
    const startKm = parseFloat(document.getElementById('km-start').value);
    const endKm = parseFloat(document.getElementById('km-end').value);
    const note = document.getElementById('km-note').value.trim();

    if (!date) {
      showFormError(errorEl, 'Introduce una fecha válida.');
      return;
    }
    if (!Number.isFinite(startKm) || startKm < 0) {
      showFormError(errorEl, 'Introduce los kilómetros de salida.');
      return;
    }
    if (!Number.isFinite(endKm) || endKm < 0) {
      showFormError(errorEl, 'Introduce los kilómetros de llegada.');
      return;
    }
    if (endKm < startKm) {
      showFormError(errorEl, 'Los kilómetros de llegada no pueden ser menores que los de salida.');
      return;
    }

    const record = { id, date, startKm: round(startKm, 1), endKm: round(endKm, 1), note };
    const idx = state.data.mileage.findIndex((m) => m.id === id);
    if (idx >= 0) {
      state.data.mileage[idx] = record;
      showToast('Registro de kilómetros actualizado.');
    } else {
      state.data.mileage.push(record);
      showToast(`Guardado: +${formatKm(record.endKm - record.startKm)}`);
    }

    saveData();
    syncPeriodToDate(date);
    document.getElementById('km-modal').close();
    render();
  }

  function openFuelModal(fuelType = 'diesel', editId = null) {
    const modal = document.getElementById('fuel-modal');
    const errorEl = document.getElementById('fuel-form-error');
    const deleteBtn = document.getElementById('fuel-delete-btn');
    errorEl.classList.add('hidden');
    state.fuelEdited = [];

    if (editId) {
      const item = state.data.fuel.find((f) => f.id === editId);
      if (!item) return;
      document.getElementById('fuel-modal-title').textContent = 'Editar repostaje';
      document.getElementById('fuel-id').value = item.id;
      setFuelTypeUI(item.type);
      document.getElementById('fuel-date').value = item.date;
      document.getElementById('fuel-cost').value = item.cost;
      document.getElementById('fuel-liters').value = item.liters !== null ? item.liters : '';
      document.getElementById('fuel-price').value = item.pricePerLiter !== null ? item.pricePerLiter : '';
      document.getElementById('fuel-odo').value = item.odometer !== null ? item.odometer : '';
      document.getElementById('fuel-station').value = item.station || '';
      deleteBtn.classList.remove('hidden');
    } else {
      const dateStr = defaultDateForCurrentPeriod();
      const lastOdo = latestOdometer();
      document.getElementById('fuel-modal-title').textContent =
        fuelType === 'adblue' ? 'Registrar repostaje de AdBlue' : 'Registrar repostaje de diésel';
      document.getElementById('fuel-id').value = '';
      setFuelTypeUI(fuelType === 'adblue' ? 'adblue' : 'diesel');
      document.getElementById('fuel-date').value = dateStr;
      document.getElementById('fuel-cost').value = '';
      document.getElementById('fuel-liters').value = '';
      document.getElementById('fuel-price').value = '';
      document.getElementById('fuel-odo').value = lastOdo !== null ? lastOdo : '';
      document.getElementById('fuel-station').value = '';
      deleteBtn.classList.add('hidden');
    }

    modal.showModal();
    setTimeout(() => document.getElementById('fuel-cost').focus(), 30);
  }

  function setFuelTypeUI(type) {
    document.getElementById('fuel-type').value = type;
    document.getElementById('fuel-type-diesel').classList.toggle('active', type === 'diesel');
    document.getElementById('fuel-type-adblue').classList.toggle('active', type === 'adblue');
    if (!document.getElementById('fuel-id').value) {
      document.getElementById('fuel-modal-title').textContent =
        type === 'adblue' ? 'Registrar repostaje de AdBlue' : 'Registrar repostaje de diésel';
    }
  }

  function autoCalcFuel(changedField) {
    state.fuelEdited = [changedField, ...state.fuelEdited.filter((f) => f !== changedField)].slice(0, 2);
    if (state.fuelEdited.length < 2) return;

    const costEl = document.getElementById('fuel-cost');
    const litersEl = document.getElementById('fuel-liters');
    const priceEl = document.getElementById('fuel-price');

    const cost = parseFloat(costEl.value);
    const liters = parseFloat(litersEl.value);
    const price = parseFloat(priceEl.value);

    const has = new Set(state.fuelEdited);
    if (has.has('liters') && has.has('price') && Number.isFinite(liters) && liters > 0 && Number.isFinite(price) && price > 0) {
      costEl.value = round(liters * price, 2).toFixed(2);
    } else if (has.has('cost') && has.has('liters') && Number.isFinite(cost) && cost > 0 && Number.isFinite(liters) && liters > 0) {
      priceEl.value = round(cost / liters, 3).toFixed(3);
    } else if (has.has('cost') && has.has('price') && Number.isFinite(cost) && cost > 0 && Number.isFinite(price) && price > 0) {
      litersEl.value = round(cost / price, 2).toFixed(2);
    }
  }

  function handleFuelSubmit(e) {
    e.preventDefault();
    const errorEl = document.getElementById('fuel-form-error');
    const id = document.getElementById('fuel-id').value || makeId();
    const type = document.getElementById('fuel-type').value === 'adblue' ? 'adblue' : 'diesel';
    const date = document.getElementById('fuel-date').value;
    const cost = parseFloat(document.getElementById('fuel-cost').value);
    const litersRaw = document.getElementById('fuel-liters').value;
    const priceRaw = document.getElementById('fuel-price').value;
    const odoRaw = document.getElementById('fuel-odo').value;
    const station = document.getElementById('fuel-station').value.trim();

    if (!date) {
      showFormError(errorEl, 'Introduce una fecha válida.');
      return;
    }
    if (!Number.isFinite(cost) || cost <= 0) {
      showFormError(errorEl, 'Introduce un importe total mayor que 0 €.');
      return;
    }

    const liters = litersRaw !== '' && Number.isFinite(parseFloat(litersRaw)) && parseFloat(litersRaw) > 0
      ? round(parseFloat(litersRaw), 2)
      : null;
    const pricePerLiter = priceRaw !== '' && Number.isFinite(parseFloat(priceRaw)) && parseFloat(priceRaw) > 0
      ? round(parseFloat(priceRaw), 3)
      : null;
    const odometer = odoRaw !== '' && Number.isFinite(parseFloat(odoRaw)) && parseFloat(odoRaw) >= 0
      ? round(parseFloat(odoRaw), 1)
      : null;

    const record = { id, date, type, cost: round(cost, 2), liters, pricePerLiter, odometer, station };
    const idx = state.data.fuel.findIndex((f) => f.id === id);
    if (idx >= 0) {
      state.data.fuel[idx] = record;
      showToast('Repostaje actualizado.');
    } else {
      state.data.fuel.push(record);
      showToast(`${type === 'adblue' ? 'AdBlue' : 'Diésel'} guardado: ${formatEuro(record.cost)}`);
    }

    saveData();
    syncPeriodToDate(date);
    document.getElementById('fuel-modal').close();
    render();
  }

  function showFormError(el, msg) {
    el.textContent = msg;
    el.classList.remove('hidden');
  }

  function syncPeriodToDate(iso) {
    if (!iso || iso.length < 7) return;
    const y = Number(iso.slice(0, 4));
    const m = Number(iso.slice(5, 7)) - 1;
    if (Number.isInteger(y) && m >= 0 && m <= 11) {
      state.year = y;
      state.month = m;
      saveUIState();
    }
  }

  function deleteMileage(id) {
    if (!confirm('¿Eliminar este registro diario de kilómetros?')) return;
    state.data.mileage = state.data.mileage.filter((m) => m.id !== id);
    saveData();
    showToast('Registro eliminado.');
    render();
  }

  function deleteFuel(id) {
    if (!confirm('¿Eliminar este repostaje?')) return;
    state.data.fuel = state.data.fuel.filter((f) => f.id !== id);
    saveData();
    showToast('Repostaje eliminado.');
    render();
  }

  // ===== EXPORTACIÓN CSV / EXCEL =====
  function csvSep() {
    return state.data.settings.csvFormat === 'intl' ? ',' : ';';
  }

  function csvNum(val, decimals = 2) {
    if (val === null || val === undefined || !Number.isFinite(val)) return '';
    const s = round(val, decimals).toFixed(decimals);
    return state.data.settings.csvFormat === 'intl' ? s : s.replace('.', ',');
  }

  function csvCell(value) {
    const str = String(value ?? '');
    const sep = csvSep();
    if (str.includes('"') || str.includes(sep) || str.includes('\n') || str.includes('\r')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function toCSV(rows) {
    const sep = csvSep();
    return '\uFEFF' + rows.map((r) => r.map(csvCell).join(sep)).join('\r\n');
  }

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportCSV(exportType) {
    const cfg = state.data.settings;
    const isAnnual = state.reportMode === 'annual';
    const tag = isAnnual ? `${state.year}` : `${state.year}-${pad2(state.month + 1)}`;
    const vehicleLine = [cfg.company, cfg.driver, cfg.plate, cfg.model].filter(Boolean).join(' | ');

    if (isAnnual) {
      const yr = computeYearSummary(state.year);
      if (exportType === 'summary') {
        const rows = [
          ['Resumen anual', String(yr.year)],
          ['Vehículo / Empresa', vehicleLine || '—'],
          [],
          ['Mes', 'Días', 'Km totales', 'Diésel (€)', 'Diésel (L)', 'AdBlue (€)', 'AdBlue (L)', 'Total gastos (€)', 'Coste (€/km)'],
          ...yr.months.map((m) => [
            MONTHS_ES[m.month],
            m.uniqueDays,
            csvNum(m.totalKm, 1),
            csvNum(m.dieselCost, 2),
            m.dieselLiters > 0 ? csvNum(m.dieselLiters, 2) : '',
            csvNum(m.adblueCost, 2),
            m.adblueLiters > 0 ? csvNum(m.adblueLiters, 2) : '',
            csvNum(m.totalCost, 2),
            m.costPerKm !== null ? csvNum(m.costPerKm, 3) : '',
          ]),
          [
            `TOTAL ${yr.year}`,
            yr.uniqueDays,
            csvNum(yr.totalKm, 1),
            csvNum(yr.dieselCost, 2),
            yr.dieselLiters > 0 ? csvNum(yr.dieselLiters, 2) : '',
            csvNum(yr.adblueCost, 2),
            yr.adblueLiters > 0 ? csvNum(yr.adblueLiters, 2) : '',
            csvNum(yr.totalCost, 2),
            yr.costPerKm !== null ? csvNum(yr.costPerKm, 3) : '',
          ],
        ];
        downloadFile(toCSV(rows), `resumen-anual-${tag}.csv`, 'text/csv;charset=utf-8');
        showToast('Resumen anual CSV descargado.');
        return;
      }

      if (exportType === 'mileage') {
        const rows = [
          ['Fecha', 'Km salida', 'Km llegada', 'Km recorridos', 'Ruta / Nota'],
          ...yr.mileage.map((m) => [formatDateES(m.date), csvNum(m.startKm, 1), csvNum(m.endKm, 1), csvNum(m.endKm - m.startKm, 1), m.note]),
          ['TOTAL', '', '', csvNum(yr.totalKm, 1), ''],
        ];
        downloadFile(toCSV(rows), `kilometros-${tag}.csv`, 'text/csv;charset=utf-8');
        showToast('Kilómetros CSV descargado.');
        return;
      }

      if (exportType === 'fuel') {
        const rows = [
          ['Fecha', 'Tipo', 'Litros', 'Precio €/L', 'Importe (€)', 'Odómetro (km)', 'Estación / Nota'],
          ...yr.fuel.map((f) => [
            formatDateES(f.date),
            f.type === 'adblue' ? 'AdBlue' : 'Diésel',
            csvNum(f.liters, 2),
            csvNum(f.pricePerLiter, 3),
            csvNum(f.cost, 2),
            csvNum(f.odometer, 1),
            f.station,
          ]),
          [],
          ['Total Diésel (€)', csvNum(yr.dieselCost, 2)],
          ['Total AdBlue (€)', csvNum(yr.adblueCost, 2)],
          ['TOTAL GASTOS (€)', csvNum(yr.totalCost, 2)],
        ];
        downloadFile(toCSV(rows), `repostajes-${tag}.csv`, 'text/csv;charset=utf-8');
        showToast('Repostajes CSV descargado.');
        return;
      }

      // full annual
      const rows = [
        ['INFORME ANUAL COCHE DE EMPRESA', String(yr.year)],
        ['Vehículo / Empresa', vehicleLine || '—'],
        [],
        ['RESUMEN POR MESES'],
        ['Mes', 'Días', 'Km totales', 'Diésel (€)', 'Diésel (L)', 'AdBlue (€)', 'AdBlue (L)', 'Total gastos (€)', 'Coste (€/km)'],
        ...yr.months.map((m) => [
          MONTHS_ES[m.month], m.uniqueDays, csvNum(m.totalKm, 1), csvNum(m.dieselCost, 2),
          m.dieselLiters > 0 ? csvNum(m.dieselLiters, 2) : '', csvNum(m.adblueCost, 2),
          m.adblueLiters > 0 ? csvNum(m.adblueLiters, 2) : '', csvNum(m.totalCost, 2),
          m.costPerKm !== null ? csvNum(m.costPerKm, 3) : '',
        ]),
        [
          `TOTAL ${yr.year}`, yr.uniqueDays, csvNum(yr.totalKm, 1), csvNum(yr.dieselCost, 2),
          yr.dieselLiters > 0 ? csvNum(yr.dieselLiters, 2) : '', csvNum(yr.adblueCost, 2),
          yr.adblueLiters > 0 ? csvNum(yr.adblueLiters, 2) : '', csvNum(yr.totalCost, 2),
          yr.costPerKm !== null ? csvNum(yr.costPerKm, 3) : '',
        ],
        [],
        ['DETALLE DE KILÓMETROS DIARIOS'],
        ['Fecha', 'Km salida', 'Km llegada', 'Km recorridos', 'Ruta / Nota'],
        ...yr.mileage.map((m) => [formatDateES(m.date), csvNum(m.startKm, 1), csvNum(m.endKm, 1), csvNum(m.endKm - m.startKm, 1), m.note]),
        [],
        ['DETALLE DE REPOSTAJES (DIÉSEL Y ADBLUE)'],
        ['Fecha', 'Tipo', 'Litros', 'Precio €/L', 'Importe (€)', 'Odómetro (km)', 'Estación / Nota'],
        ...yr.fuel.map((f) => [
          formatDateES(f.date), f.type === 'adblue' ? 'AdBlue' : 'Diésel', csvNum(f.liters, 2),
          csvNum(f.pricePerLiter, 3), csvNum(f.cost, 2), csvNum(f.odometer, 1), f.station,
        ]),
      ];
      downloadFile(toCSV(rows), `informe-completo-${tag}.csv`, 'text/csv;charset=utf-8');
      showToast('Informe completo anual CSV descargado.');
      return;
    }

    // Exportaciones mensuales
    const s = computeMonthSummary(state.year, state.month);
    if (exportType === 'summary') {
      const rows = [
        ['RESUMEN MENSUAL COCHE DE EMPRESA', s.label],
        ['Vehículo / Empresa', vehicleLine || '—'],
        [],
        ['Concepto', 'Valor', 'Unidad / Detalle'],
        ['Kilómetros totales', csvNum(s.totalKm, 1), `${s.uniqueDays} días`],
        ['Gasto de diésel total', csvNum(s.dieselCost, 2), `€ (${s.dieselCount} repostajes)`],
        ['Litros de diésel', s.dieselLiters > 0 ? csvNum(s.dieselLiters, 2) : '', 'L'],
        ['Gasto de AdBlue total', csvNum(s.adblueCost, 2), `€ (${s.adblueCount} repostajes)`],
        ['Litros de AdBlue', s.adblueLiters > 0 ? csvNum(s.adblueLiters, 2) : '', 'L'],
        ['Total gastos (Diésel + AdBlue)', csvNum(s.totalCost, 2), '€'],
        ['Coste medio por km', s.costPerKm !== null ? csvNum(s.costPerKm, 3) : '', '€/km'],
        ['Consumo estimado diésel', s.dieselConsumption !== null ? csvNum(s.dieselConsumption, 2) : '', 'L/100km'],
      ];
      downloadFile(toCSV(rows), `resumen-mensual-${tag}.csv`, 'text/csv;charset=utf-8');
      showToast('Resumen mensual CSV descargado.');
    } else if (exportType === 'mileage') {
      const rows = [
        ['Fecha', 'Km salida', 'Km llegada', 'Km recorridos', 'Ruta / Nota'],
        ...s.mileage.map((m) => [formatDateES(m.date), csvNum(m.startKm, 1), csvNum(m.endKm, 1), csvNum(m.endKm - m.startKm, 1), m.note]),
        ['TOTAL', '', '', csvNum(s.totalKm, 1), `${s.uniqueDays} días`],
      ];
      downloadFile(toCSV(rows), `kilometros-${tag}.csv`, 'text/csv;charset=utf-8');
      showToast('Kilómetros CSV descargado.');
    } else if (exportType === 'fuel') {
      const rows = [
        ['Fecha', 'Tipo', 'Litros', 'Precio €/L', 'Importe (€)', 'Odómetro (km)', 'Estación / Nota'],
        ...s.fuel.map((f) => [
          formatDateES(f.date),
          f.type === 'adblue' ? 'AdBlue' : 'Diésel',
          csvNum(f.liters, 2),
          csvNum(f.pricePerLiter, 3),
          csvNum(f.cost, 2),
          csvNum(f.odometer, 1),
          f.station,
        ]),
        [],
        ['Total Diésel (€)', csvNum(s.dieselCost, 2)],
        ['Total AdBlue (€)', csvNum(s.adblueCost, 2)],
        ['TOTAL GASTOS (€)', csvNum(s.totalCost, 2)],
      ];
      downloadFile(toCSV(rows), `repostajes-${tag}.csv`, 'text/csv;charset=utf-8');
      showToast('Repostajes CSV descargado.');
    } else {
      const rows = [
        ['INFORME MENSUAL COCHE DE EMPRESA', s.label],
        ['Vehículo / Empresa', vehicleLine || '—'],
        [],
        ['RESUMEN'],
        ['Kilómetros totales', csvNum(s.totalKm, 1), 'km'],
        ['Gasto de diésel total', csvNum(s.dieselCost, 2), '€'],
        ['Gasto de AdBlue total', csvNum(s.adblueCost, 2), '€'],
        ['Total gastos', csvNum(s.totalCost, 2), '€'],
        [],
        ['KILÓMETROS DIARIOS'],
        ['Fecha', 'Km salida', 'Km llegada', 'Km recorridos', 'Ruta / Nota'],
        ...s.mileage.map((m) => [formatDateES(m.date), csvNum(m.startKm, 1), csvNum(m.endKm, 1), csvNum(m.endKm - m.startKm, 1), m.note]),
        ['TOTAL KM', '', '', csvNum(s.totalKm, 1), ''],
        [],
        ['REPOSTAJES (DIÉSEL Y ADBLUE)'],
        ['Fecha', 'Tipo', 'Litros', 'Precio €/L', 'Importe (€)', 'Odómetro (km)', 'Estación / Nota'],
        ...s.fuel.map((f) => [
          formatDateES(f.date),
          f.type === 'adblue' ? 'AdBlue' : 'Diésel',
          csvNum(f.liters, 2),
          csvNum(f.pricePerLiter, 3),
          csvNum(f.cost, 2),
          csvNum(f.odometer, 1),
          f.station,
        ]),
        ['TOTAL DIÉSEL', '', s.dieselLiters > 0 ? csvNum(s.dieselLiters, 2) : '', '', csvNum(s.dieselCost, 2)],
        ['TOTAL ADBLUE', '', s.adblueLiters > 0 ? csvNum(s.adblueLiters, 2) : '', '', csvNum(s.adblueCost, 2)],
        ['TOTAL GASTOS', '', '', '', csvNum(s.totalCost, 2)],
      ];
      downloadFile(toCSV(rows), `informe-completo-${tag}.csv`, 'text/csv;charset=utf-8');
      showToast('Informe completo mensual CSV descargado.');
    }
  }

  // ===== IMPRESIÓN / PDF =====
  function printReport() {
    const area = document.getElementById('print-area');
    const cfg = state.data.settings;
    const printedAt = new Date().toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const headerMeta = `
      <div class="print-meta">
        ${cfg.company ? `<div><strong>${escapeHtml(cfg.company)}</strong></div>` : ''}
        ${cfg.driver ? `<div>Conductor: ${escapeHtml(cfg.driver)}</div>` : ''}
        ${cfg.plate || cfg.model ? `<div>Vehículo: ${escapeHtml([cfg.plate, cfg.model].filter(Boolean).join(' · '))}</div>` : ''}
        <div>Emitido: ${printedAt}</div>
      </div>`;

    if (state.reportMode === 'annual') {
      const yr = computeYearSummary(state.year);
      area.innerHTML = `
        <div class="print-header">
          <div>
            <h1>Informe anual de kilómetros y gastos</h1>
            <p>Coche de empresa · Año ${yr.year}</p>
          </div>
          ${headerMeta}
        </div>
        <div class="print-kpis">
          <div class="print-kpi"><span>Kilómetros totales</span><strong>${formatKm(yr.totalKm)}</strong><small>${yr.uniqueDays} días</small></div>
          <div class="print-kpi"><span>Gasto diésel total</span><strong>${formatEuro(yr.dieselCost)}</strong><small>${yr.dieselLiters > 0 ? formatLiters(yr.dieselLiters) : `${yr.dieselCount} rep.`}</small></div>
          <div class="print-kpi"><span>Gasto AdBlue total</span><strong>${formatEuro(yr.adblueCost)}</strong><small>${yr.adblueLiters > 0 ? formatLiters(yr.adblueLiters) : `${yr.adblueCount} rep.`}</small></div>
          <div class="print-kpi"><span>Total gastos</span><strong>${formatEuro(yr.totalCost)}</strong><small>${yr.costPerKm !== null ? `${fmtDec3.format(yr.costPerKm)} €/km` : '— €/km'}</small></div>
        </div>
        <h2 class="print-section-title">Desglose mensual — ${yr.year}</h2>
        <table class="print-table">
          <thead>
            <tr>
              <th>Mes</th>
              <th class="num">Días</th>
              <th class="num">Km totales</th>
              <th class="num">Diésel (€)</th>
              <th class="num">Diésel (L)</th>
              <th class="num">AdBlue (€)</th>
              <th class="num">AdBlue (L)</th>
              <th class="num">Total (€)</th>
              <th class="num">€/km</th>
            </tr>
          </thead>
          <tbody>
            ${yr.months.map((m) => `
              <tr>
                <td>${MONTHS_ES[m.month]}</td>
                <td class="num">${m.uniqueDays}</td>
                <td class="num">${formatKm(m.totalKm)}</td>
                <td class="num">${formatEuro(m.dieselCost)}</td>
                <td class="num">${m.dieselLiters > 0 ? formatLiters(m.dieselLiters) : '—'}</td>
                <td class="num">${formatEuro(m.adblueCost)}</td>
                <td class="num">${m.adblueLiters > 0 ? formatLiters(m.adblueLiters) : '—'}</td>
                <td class="num"><strong>${formatEuro(m.totalCost)}</strong></td>
                <td class="num">${m.costPerKm !== null ? `${fmtDec3.format(m.costPerKm)} €` : '—'}</td>
              </tr>`).join('')}
          </tbody>
          <tfoot>
            <tr>
              <td>TOTAL ${yr.year}</td>
              <td class="num">${yr.uniqueDays}</td>
              <td class="num">${formatKm(yr.totalKm)}</td>
              <td class="num">${formatEuro(yr.dieselCost)}</td>
              <td class="num">${yr.dieselLiters > 0 ? formatLiters(yr.dieselLiters) : '—'}</td>
              <td class="num">${formatEuro(yr.adblueCost)}</td>
              <td class="num">${yr.adblueLiters > 0 ? formatLiters(yr.adblueLiters) : '—'}</td>
              <td class="num">${formatEuro(yr.totalCost)}</td>
              <td class="num">${yr.costPerKm !== null ? `${fmtDec3.format(yr.costPerKm)} €` : '—'}</td>
            </tr>
          </tfoot>
        </table>
        <div class="print-sign">
          <div>Firma del conductor</div>
          <div>Visto bueno empresa / gestoría</div>
        </div>
        <div class="print-footer">
          <span>Km Empresa · Registro local</span>
          <span>Año ${yr.year}</span>
        </div>`;
    } else {
      const s = computeMonthSummary(state.year, state.month);
      area.innerHTML = `
        <div class="print-header">
          <div>
            <h1>Informe mensual de kilómetros y gastos</h1>
            <p>Coche de empresa · ${escapeHtml(s.label)}</p>
          </div>
          ${headerMeta}
        </div>
        <div class="print-kpis">
          <div class="print-kpi"><span>Kilómetros totales</span><strong>${formatKm(s.totalKm)}</strong><small>${s.uniqueDays} días</small></div>
          <div class="print-kpi"><span>Gasto diésel total</span><strong>${formatEuro(s.dieselCost)}</strong><small>${s.dieselLiters > 0 ? formatLiters(s.dieselLiters) : `${s.dieselCount} rep.`}</small></div>
          <div class="print-kpi"><span>Gasto AdBlue total</span><strong>${formatEuro(s.adblueCost)}</strong><small>${s.adblueLiters > 0 ? formatLiters(s.adblueLiters) : `${s.adblueCount} rep.`}</small></div>
          <div class="print-kpi"><span>Total gastos</span><strong>${formatEuro(s.totalCost)}</strong><small>${s.costPerKm !== null ? `${fmtDec3.format(s.costPerKm)} €/km` : '— €/km'}</small></div>
        </div>

        <h2 class="print-section-title">1. Registro diario de kilómetros</h2>
        <table class="print-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th class="num">Km salida</th>
              <th class="num">Km llegada</th>
              <th class="num">Km recorridos</th>
              <th>Ruta / Nota</th>
            </tr>
          </thead>
          <tbody>
            ${s.mileage.length
              ? s.mileage.map((m) => `
                  <tr>
                    <td>${formatDateES(m.date)}</td>
                    <td class="num">${formatOdo(m.startKm)} km</td>
                    <td class="num">${formatOdo(m.endKm)} km</td>
                    <td class="num">${formatKm(m.endKm - m.startKm)}</td>
                    <td>${m.note ? escapeHtml(m.note) : '—'}</td>
                  </tr>`).join('')
              : `<tr><td colspan="5">Sin registros de kilómetros en este mes.</td></tr>`}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="3">Total kilómetros (${s.uniqueDays} días)</td>
              <td class="num">${formatKm(s.totalKm)}</td>
              <td></td>
            </tr>
          </tfoot>
        </table>

        <h2 class="print-section-title">2. Repostajes de diésel y AdBlue</h2>
        <table class="print-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Tipo</th>
              <th class="num">Litros</th>
              <th class="num">€/L</th>
              <th class="num">Importe</th>
              <th class="num">Odómetro</th>
              <th>Estación / Nota</th>
            </tr>
          </thead>
          <tbody>
            ${s.fuel.length
              ? s.fuel.map((f) => `
                  <tr>
                    <td>${formatDateES(f.date)}</td>
                    <td>${f.type === 'adblue' ? 'AdBlue' : 'Diésel'}</td>
                    <td class="num">${f.liters !== null ? formatLiters(f.liters) : '—'}</td>
                    <td class="num">${f.pricePerLiter !== null ? `${fmtDec3.format(f.pricePerLiter)} €` : '—'}</td>
                    <td class="num">${formatEuro(f.cost)}</td>
                    <td class="num">${f.odometer !== null ? `${formatOdo(f.odometer)} km` : '—'}</td>
                    <td>${f.station ? escapeHtml(f.station) : '—'}</td>
                  </tr>`).join('')
              : `<tr><td colspan="7">Sin repostajes en este mes.</td></tr>`}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="4">Total Diésel</td>
              <td class="num">${formatEuro(s.dieselCost)}</td>
              <td colspan="2">${s.dieselLiters > 0 ? formatLiters(s.dieselLiters) : ''}</td>
            </tr>
            <tr>
              <td colspan="4">Total AdBlue</td>
              <td class="num">${formatEuro(s.adblueCost)}</td>
              <td colspan="2">${s.adblueLiters > 0 ? formatLiters(s.adblueLiters) : ''}</td>
            </tr>
            <tr>
              <td colspan="4">TOTAL GASTOS DEL MES</td>
              <td class="num">${formatEuro(s.totalCost)}</td>
              <td colspan="2"></td>
            </tr>
          </tfoot>
        </table>

        <div class="print-sign">
          <div>Firma del conductor</div>
          <div>Visto bueno empresa / gestoría</div>
        </div>
        <div class="print-footer">
          <span>Km Empresa · Registro local</span>
          <span>${escapeHtml(s.label)}</span>
        </div>`;
    }

    const oldTitle = document.title;
    document.title = state.reportMode === 'annual'
      ? `Informe-anual-${state.year}`
      : `Informe-${state.year}-${pad2(state.month + 1)}`;
    window.print();
    setTimeout(() => { document.title = oldTitle; }, 500);
  }

  // ===== BACKUP JSON / DEMO =====
  function exportBackupJSON() {
    const filename = `copia-km-empresa-${toISODate(new Date())}.json`;
    downloadFile(JSON.stringify(state.data, null, 2), filename, 'application/json');
    showToast('Copia de seguridad descargada.');
  }

  function importBackupJSON(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || (!Array.isArray(parsed.mileage) && !Array.isArray(parsed.fuel))) {
          showToast('El archivo no tiene un formato válido de copia de seguridad.');
          return;
        }
        const incomingMileage = (parsed.mileage || []).map(sanitizeMileage).filter(Boolean);
        const incomingFuel = (parsed.fuel || []).map(sanitizeFuel).filter(Boolean);

        const replace = confirm(
          `Se encontraron ${incomingMileage.length} registros de km y ${incomingFuel.length} repostajes.\n\n` +
          'Pulsa Aceptar para REEMPLAZAR tus datos actuales, o Cancelar para no hacer cambios.'
        );
        if (!replace) return;

        state.data = {
          version: 1,
          settings: { ...DEFAULT_DATA().settings, ...(parsed.settings || {}) },
          mileage: incomingMileage,
          fuel: incomingFuel,
        };
        saveData();
        showToast('Copia de seguridad restaurada correctamente.');
        render();
      } catch {
        showToast('No se pudo leer el archivo JSON.');
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function loadDemoData() {
    if ((state.data.mileage.length || state.data.fuel.length) &&
      !confirm('Esto sustituirá los datos actuales por registros de ejemplo para probar la app. ¿Continuar?')) {
      return;
    }

    const y = state.year;
    const m = state.month;
    const pm = (offset) => {
      const d = new Date(y, m + offset, 1);
      return { y: d.getFullYear(), m: d.getMonth() };
    };
    const mkDate = (yy, mm, dd) => {
      const maxD = new Date(yy, mm + 1, 0).getDate();
      return `${yy}-${pad2(mm + 1)}-${pad2(Math.min(dd, maxD))}`;
    };

    const prev = pm(-1);
    let odo = 45000;
    const mileage = [];
    const routes = [
      'Ruta clientes centro',
      'Visita delegación norte',
      'Reunión proveedor',
      'Desplazamiento obra sur',
      'Reparto zona industrial',
      'Visita técnica y oficina',
    ];

    // Mes anterior
    [2, 5, 9, 13, 18, 22, 26].forEach((day, i) => {
      const dist = [124, 186, 95, 210, 142, 168, 118][i];
      mileage.push({ id: makeId(), date: mkDate(prev.y, prev.m, day), startKm: odo, endKm: odo + dist, note: routes[i % routes.length] });
      odo += dist;
    });

    // Mes actual
    const curDays = [1, 2, 4, 5, 8, 9, 11, 14, 16, 18];
    const curDists = [138, 164, 92, 215, 147, 110, 198, 126, 174, 155];
    curDays.forEach((day, i) => {
      const dist = curDists[i];
      mileage.push({ id: makeId(), date: mkDate(y, m, day), startKm: odo, endKm: odo + dist, note: routes[i % routes.length] });
      odo += dist;
    });

    const fuel = [
      { id: makeId(), date: mkDate(prev.y, prev.m, 6), type: 'diesel', cost: 68.40, liters: 44.16, pricePerLiter: 1.549, odometer: 45310, station: 'Repsol A-2' },
      { id: makeId(), date: mkDate(prev.y, prev.m, 19), type: 'diesel', cost: 64.90, liters: 42.17, pricePerLiter: 1.539, odometer: 45920, station: 'Cepsa Norte' },
      { id: makeId(), date: mkDate(y, m, 5), type: 'diesel', cost: 72.10, liters: 46.55, pricePerLiter: 1.549, odometer: 46652, station: 'Repsol A-2' },
      { id: makeId(), date: mkDate(y, m, 11), type: 'adblue', cost: 16.50, liters: 15.00, pricePerLiter: 1.100, odometer: 47107, station: 'BP Área Servicio' },
      { id: makeId(), date: mkDate(y, m, 16), type: 'diesel', cost: 66.20, liters: 43.01, pricePerLiter: 1.539, odometer: 47407, station: 'Galp Centro' },
    ];

    state.data = {
      version: 1,
      settings: {
        ...state.data.settings,
        company: state.data.settings.company || 'Ejemplo Empresa S.L.',
        driver: state.data.settings.driver || 'Conductor Principal',
        plate: state.data.settings.plate || '1234 KLM',
        model: state.data.settings.model || 'Seat León 2.0 TDI',
      },
      mileage,
      fuel,
    };
    saveData();
    showToast('Datos de ejemplo cargados.');
    render();
  }

  function clearAllData() {
    if (!confirm('¿Seguro que quieres BORRAR todos los kilómetros y repostajes? Te recomendamos descargar antes una copia de seguridad JSON.')) {
      return;
    }
    const keepSettings = { ...state.data.settings };
    state.data = DEFAULT_DATA();
    state.data.settings = keepSettings;
    saveData();
    showToast('Todos los registros han sido borrados.');
    render();
  }

  // ===== TOAST =====
  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
  }

  // ===== EVENTOS =====
  function bindEvents() {
    // Navegación
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.view;
        if (state.view !== 'mileage') {
          state.bulkEditMode = false;
          state.bulkDraft = [];
        }
        render();
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
    });

    // Selector de periodo
    document.getElementById('prev-period-btn').addEventListener('click', () => {
      state.bulkEditMode = false;
      state.bulkDraft = [];
      if (state.view === 'reports' && state.reportMode === 'annual') {
        state.year -= 1;
      } else {
        state.month -= 1;
        if (state.month < 0) {
          state.month = 11;
          state.year -= 1;
        }
      }
      saveUIState();
      render();
    });
    document.getElementById('next-period-btn').addEventListener('click', () => {
      state.bulkEditMode = false;
      state.bulkDraft = [];
      if (state.view === 'reports' && state.reportMode === 'annual') {
        state.year += 1;
      } else {
        state.month += 1;
        if (state.month > 11) {
          state.month = 0;
          state.year += 1;
        }
      }
      saveUIState();
      render();
    });

    // Delegación global de clicks
    document.addEventListener('click', (e) => {
      const actionBtn = e.target.closest('[data-action]');
      if (actionBtn) {
        const action = actionBtn.dataset.action;
        if (action === 'open-km-modal') openKmModal();
        else if (action === 'toggle-bulk-edit') {
          if (state.bulkEditMode) cancelBulkEdit();
          else enterBulkEdit();
        }
        else if (action === 'bulk-add-row') addBulkDraftRow();
        else if (action === 'bulk-cancel') cancelBulkEdit();
        else if (action === 'bulk-save') saveBulkEdit();
        else if (action === 'open-fuel-modal') openFuelModal(actionBtn.dataset.fuelType || 'diesel');
        else if (action === 'go-reports') { state.view = 'reports'; render(); }
        else if (action === 'go-settings') { state.view = 'settings'; render(); }
        else if (action === 'link-file') linkAutoSaveFile();
        else if (action === 'reconnect-file') reconnectAutoSaveFile();
        else if (action === 'unlink-file') unlinkAutoSaveFile();
        else if (action === 'print-report') printReport();
        else if (action === 'export-csv') exportCSV(actionBtn.dataset.exportType);
        else if (action === 'backup-export') exportBackupJSON();
        else if (action === 'load-demo') loadDemoData();
        else if (action === 'clear-all') clearAllData();
        else if (action === 'install-pwa') triggerInstallPWA();
        return;
      }

      const dateStepBtn = e.target.closest('[data-date-step]');
      if (dateStepBtn) {
        const dateEl = document.getElementById('km-date');
        const current = dateEl.value || defaultDateForCurrentPeriod();
        dateEl.value = shiftISODate(current, Number(dateStepBtn.dataset.dateStep));
        dateEl.dispatchEvent(new Event('change'));
        return;
      }

      const bulkRemoveBtn = e.target.closest('[data-bulk-remove]');
      if (bulkRemoveBtn) {
        const rowId = bulkRemoveBtn.dataset.bulkRemove;
        const row = state.bulkDraft.find((r) => r.id === rowId);
        if (row) {
          row.deleted = true;
          renderMileageBulkEditor(document.getElementById('mileage-list-wrap'), computeMonthSummary(state.year, state.month));
        }
        return;
      }

      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) {
        document.getElementById(closeBtn.dataset.closeModal).close();
        return;
      }

      const delBtn = e.target.closest('[data-delete-kind]');
      if (delBtn) {
        if (delBtn.dataset.deleteKind === 'km') deleteMileage(delBtn.dataset.deleteId);
        else deleteFuel(delBtn.dataset.deleteId);
        return;
      }

      const editBtn = e.target.closest('[data-edit-kind]');
      if (editBtn) {
        const kind = editBtn.dataset.editKind;
        const id = editBtn.dataset.editId;
        if (kind === 'km') openKmModal(id);
        else openFuelModal(kind, id);
        return;
      }

      const chartBtn = e.target.closest('[data-chart-mode]');
      if (chartBtn) {
        state.chartMode = chartBtn.dataset.chartMode;
        renderDashboardChart(computeMonthSummary(state.year, state.month));
        return;
      }

      const fuelFilterBtn = e.target.closest('[data-fuel-filter]');
      if (fuelFilterBtn) {
        state.fuelFilter = fuelFilterBtn.dataset.fuelFilter;
        renderFuelView(computeMonthSummary(state.year, state.month));
        return;
      }

      const reportModeBtn = e.target.closest('[data-report-mode]');
      if (reportModeBtn) {
        state.reportMode = reportModeBtn.dataset.reportMode;
        updateHeader();
        renderReportsView();
        return;
      }

      const selectFuelBtn = e.target.closest('[data-select-fuel]');
      if (selectFuelBtn) {
        setFuelTypeUI(selectFuelBtn.dataset.selectFuel);
      }
    });

    // Cambios en tiempo real en edición rápida de días
    document.getElementById('mileage-list-wrap').addEventListener('input', (e) => {
      const field = e.target.dataset && e.target.dataset.bulkField;
      if (!field) return;
      const rowEl = e.target.closest('[data-bulk-row]');
      if (!rowEl) return;
      const rowId = rowEl.dataset.bulkRow;
      const row = state.bulkDraft.find((r) => r.id === rowId);
      if (!row) return;
      row[field] = e.target.value;

      // Sincroniza vista escritorio/móvil y recalcula km del día + totales
      const s = parseFloat(row.startKm);
      const en = parseFloat(row.endKm);
      const validPair = Number.isFinite(s) && Number.isFinite(en) && s >= 0 && en >= s;
      const diffText = validPair ? `+${formatKm(round(en - s, 1))}` : '—';
      const invalidEnd = row.endKm !== '' && (!Number.isFinite(en) || (Number.isFinite(s) && en < s));

      document.querySelectorAll(`[data-bulk-row="${CSS.escape(rowId)}"]`).forEach((el) => {
        const inp = el.querySelector(`[data-bulk-field="${field}"]`);
        if (inp && inp !== e.target) inp.value = e.target.value;
        const endInp = el.querySelector('[data-bulk-field="endKm"]');
        if (endInp) endInp.classList.toggle('is-invalid', invalidEnd);
        const badge = el.querySelector(`[data-bulk-diff="${CSS.escape(rowId)}"]`);
        if (badge) badge.textContent = diffText;
      });
      updateBulkDraftTotalsUI();
    });

    // Cerrar modales al hacer click fuera del card
    ['km-modal', 'fuel-modal'].forEach((id) => {
      const dialog = document.getElementById(id);
      dialog.addEventListener('click', (e) => {
        if (e.target === dialog) dialog.close();
      });
    });

    // Form Km
    document.getElementById('km-form').addEventListener('submit', handleKmSubmit);
    document.getElementById('km-start').addEventListener('input', () => {
      state.kmStartEdited = true;
      updateKmPreview();
    });
    document.getElementById('km-end').addEventListener('input', updateKmPreview);
    document.getElementById('km-date').addEventListener('change', () => {
      if (!document.getElementById('km-id').value && !state.kmStartEdited) {
        const prev = findPreviousEndKm(document.getElementById('km-date').value);
        if (prev) document.getElementById('km-start').value = prev.endKm;
      }
      updateKmPreview();
    });
    document.getElementById('km-delete-btn').addEventListener('click', () => {
      const id = document.getElementById('km-id').value;
      if (id && confirm('¿Eliminar este registro diario de kilómetros?')) {
        state.data.mileage = state.data.mileage.filter((m) => m.id !== id);
        saveData();
        document.getElementById('km-modal').close();
        showToast('Registro eliminado.');
        render();
      }
    });

    // Form Repostaje
    document.getElementById('fuel-form').addEventListener('submit', handleFuelSubmit);
    document.getElementById('fuel-cost').addEventListener('input', () => autoCalcFuel('cost'));
    document.getElementById('fuel-liters').addEventListener('input', () => autoCalcFuel('liters'));
    document.getElementById('fuel-price').addEventListener('input', () => autoCalcFuel('price'));
    document.getElementById('fuel-delete-btn').addEventListener('click', () => {
      const id = document.getElementById('fuel-id').value;
      if (id && confirm('¿Eliminar este repostaje?')) {
        state.data.fuel = state.data.fuel.filter((f) => f.id !== id);
        saveData();
        document.getElementById('fuel-modal').close();
        showToast('Repostaje eliminado.');
        render();
      }
    });

    // Ajustes
    document.getElementById('settings-form').addEventListener('submit', (e) => {
      e.preventDefault();
      state.data.settings = {
        company: document.getElementById('cfg-company').value.trim(),
        driver: document.getElementById('cfg-driver').value.trim(),
        plate: document.getElementById('cfg-plate').value.trim().toUpperCase(),
        model: document.getElementById('cfg-model').value.trim(),
        csvFormat: document.getElementById('cfg-csv-format').value,
        theme: document.getElementById('cfg-theme').value,
      };
      saveData();
      showToast('Ajustes guardados.');
      render();
    });

    document.getElementById('cfg-theme').addEventListener('change', (e) => {
      state.data.settings.theme = e.target.value;
      saveData();
      applyTheme();
    });

    // Importar JSON
    document.getElementById('backup-import-input').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      importBackupJSON(file);
      e.target.value = '';
    });

    // Cambio de tema del sistema en modo auto
    if (window.matchMedia) {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (state.data.settings.theme === 'auto') applyTheme();
      });
    }

    // Teclado Enter en elementos de actividad reciente
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('activity-item')) {
        e.target.click();
      }
    });
  }

  // ===== PWA: SERVICE WORKER + INSTALACIÓN =====
  function initPWA() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
      document.querySelectorAll('.install-btn').forEach((btn) => btn.classList.remove('hidden'));
    });

    window.addEventListener('appinstalled', () => {
      state.deferredInstallPrompt = null;
      document.querySelectorAll('.install-btn').forEach((btn) => btn.classList.add('hidden'));
      showToast('¡App instalada en tu dispositivo!');
    });

    // Accesos directos de manifest.json
    const params = new URLSearchParams(location.search);
    const action = params.get('action');
    if (action === 'add-km') {
      setTimeout(() => openKmModal(), 120);
    } else if (action === 'add-fuel') {
      setTimeout(() => openFuelModal('diesel'), 120);
    }
  }

  async function triggerInstallPWA() {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    try {
      await state.deferredInstallPrompt.userChoice;
    } catch {}
    state.deferredInstallPrompt = null;
    document.querySelectorAll('.install-btn').forEach((btn) => btn.classList.add('hidden'));
  }

  // ===== INICIO =====
  bindEvents();
  render();
  initAsyncPersistence();
  initPWA();
})();
