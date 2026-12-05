/**
 * Capa de persistencia local:
 * - localStorage para deudores, préstamos y ajustes
 * - IndexedDB para archivos adjuntos (fotos de DNI, recibos, pagarés)
 * - Exportación/Importación JSON y exportación CSV
 */
(function (root) {
  'use strict';

  const STORAGE_KEY = 'cobranzas_pro_state_v1';
  const IDB_NAME = 'cobranzas_pro_files';
  const IDB_STORE = 'attachments';

  const DEFAULT_STATE = {
    settings: {
      currencySymbol: 'S/',
      currencyCode: 'PEN',
      defaultInterestRate: 20,
      defaultInterestMode: 'total',
      defaultFrequency: 'mensual'
    },
    debtors: [],
    debts: []
  };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return clone(DEFAULT_STATE);
      const parsed = JSON.parse(raw);
      return {
        settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
        debtors: Array.isArray(parsed.debtors) ? parsed.debtors : [],
        debts: Array.isArray(parsed.debts) ? parsed.debts : []
      };
    } catch (err) {
      console.error('Error al cargar estado:', err);
      return clone(DEFAULT_STATE);
    }
  }

  function saveState(state) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (err) {
      console.error('Error al guardar estado:', err);
      return false;
    }
  }

  function generateId(prefix) {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
    }
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  // --- IndexedDB para adjuntos ---
  function openDB() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB no disponible'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveAttachment(fileObj) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(fileObj);
      tx.oncomplete = () => resolve(fileObj.id);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getAttachment(id) {
    if (!id) return null;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function deleteAttachment(id) {
    if (!id) return;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getAllAttachments() {
    try {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  async function exportBackupJSON(state) {
    const attachments = await getAllAttachments();
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      state,
      attachments
    };
    return JSON.stringify(payload, null, 2);
  }

  async function importBackupJSON(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || !parsed.state) {
      throw new Error('Archivo de respaldo inválido.');
    }
    const nextState = {
      settings: { ...DEFAULT_STATE.settings, ...(parsed.state.settings || {}) },
      debtors: Array.isArray(parsed.state.debtors) ? parsed.state.debtors : [],
      debts: Array.isArray(parsed.state.debts) ? parsed.state.debts : []
    };
    saveState(nextState);
    if (Array.isArray(parsed.attachments)) {
      for (const att of parsed.attachments) {
        if (att && att.id) {
          await saveAttachment(att).catch(() => {});
        }
      }
    }
    return nextState;
  }

  function buildCSV(state, calcApi) {
    const headers = [
      'Tipo',
      'Nombre o Entidad',
      'DNI / RUC',
      'Teléfono',
      'Dirección',
      'Fecha Inicio',
      'Fecha Fin',
      'Cuotas',
      'Frecuencia',
      'Capital',
      'Porcentaje (%)',
      'Modo Interés',
      'Interés Generado',
      'Monto Final',
      'Pagado',
      'Saldo Pendiente',
      'Estado'
    ];
    const debtorMap = new Map(state.debtors.map((d) => [d.id, d]));
    const rows = [headers];

    for (const debt of state.debts) {
      const debtor = debtorMap.get(debt.debtorId) || {};
      const summary = calcApi.summarizeDebt(debt);
      rows.push([
        debtor.type || 'persona',
        debtor.name || '',
        debtor.dni || '',
        debtor.phone || '',
        debtor.address || '',
        debt.startDate || '',
        debt.endDate || '',
        summary.totalInstallments,
        debt.frequency || 'mensual',
        summary.principal.toFixed(2),
        summary.interestRate,
        debt.interestMode === 'mensual' ? 'Mensual' : 'Total',
        summary.interestAmount.toFixed(2),
        summary.finalAmount.toFixed(2),
        summary.paidAmount.toFixed(2),
        summary.pendingAmount.toFixed(2),
        summary.status.toUpperCase()
      ]);
    }

    return '\uFEFF' + rows
      .map((row) =>
        row
          .map((cell) => {
            const s = String(cell ?? '').replace(/"/g, '""');
            return `"${s}"`;
          })
          .join(',')
      )
      .join('\r\n');
  }

  root.DebtStorage = {
    DEFAULT_STATE,
    loadState,
    saveState,
    generateId,
    saveAttachment,
    getAttachment,
    deleteAttachment,
    exportBackupJSON,
    importBackupJSON,
    buildCSV
  };
})(window);
