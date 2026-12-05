(function () {
  'use strict';

  const Calc = window.DebtCalc;
  const Store = window.DebtStorage;

  let state = Store.loadState();
  let activeTab = 'home';
  let debtFilter = 'all';
  let debtorTypeFilter = 'all';
  let endDateManuallyEdited = false;
  let deferredInstallPrompt = null;

  // Buffers temporales para adjuntos en formularios
  let pendingDebtorAttachment = null;
  let pendingDebtAttachment = null;
  let pendingEditDebtorAttachment = null;

  const $ = (id) => document.getElementById(id);

  // --- Helpers de formato y seguridad ---
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatMoney(amount) {
    const sym = state.settings.currencySymbol || 'S/';
    const num = Number(amount) || 0;
    return `${sym} ${num.toLocaleString('es-PE', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })}`;
  }

  function formatDateDisplay(iso) {
    if (!iso) return '-';
    const parts = iso.split('-');
    if (parts.length !== 3) return iso;
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }

  function todayISO() {
    return Calc.formatISODate(new Date());
  }

  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  function persist() {
    Store.saveState(state);
  }

  function cleanPhoneForWhatsApp(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    if (!digits) return '';
    return digits.length === 9 ? `51${digits}` : digits;
  }

  // --- Manejo de archivos adjuntos (Imagen / PDF) ---
  function readFileAsAttachment(file) {
    return new Promise((resolve, reject) => {
      if (!file) return resolve(null);
      const reader = new FileReader();
      reader.onload = () => {
        resolve({
          id: Store.generateId('att'),
          name: file.name,
          type: file.type || 'application/octet-stream',
          size: file.size,
          dataUrl: reader.result
        });
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  function renderAttachmentPreview(containerId, att, onClear) {
    const container = $(containerId);
    if (!att) {
      container.innerHTML = '';
      container.classList.add('hidden');
      return;
    }
    container.classList.remove('hidden');
    const isImage = att.type && att.type.startsWith('image/');
    container.innerHTML = `
      ${isImage ? `<img src="${att.dataUrl}" alt="Adjunto" />` : `<span>📄</span>`}
      <div style="flex:1; min-width:0;">
        <div style="font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(att.name)}</div>
        <div class="muted" style="margin:0; font-size:11px;">${Math.round((att.size || 0) / 1024)} KB</div>
      </div>
      ${onClear ? `<button type="button" class="btn-ghost btn-sm" id="${containerId}_clear">Quitar</button>` : ''}
    `;
    if (onClear) {
      const btn = $(`${containerId}_clear`);
      if (btn) btn.onclick = onClear;
    }
  }

  // --- Navegación por pestañas ---
  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll('.tab-view').forEach((v) => v.classList.remove('active'));
    document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));

    const view = $(`view-${tabName}`);
    if (view) view.classList.add('active');
    const navBtn = document.querySelector(`.nav-item[data-tab="${tabName}"]`);
    if (navBtn) navBtn.classList.add('active');

    const titles = {
      home: ['Cobranzas Pro', 'Control de préstamos y cuotas'],
      debts: ['Deudas Registradas', 'Préstamos, cuotas y porcentajes'],
      debtors: ['Personas y Entidades', 'Totales consolidados por deudor'],
      calc: ['Calculadora de Préstamo', 'Simula porcentaje y monto final']
    };
    const [title, sub] = titles[tabName] || titles.home;
    $('headerTitle').textContent = title;
    $('headerSubtitle').textContent = sub;

    renderAll();
  }

  // --- Modales ---
  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  // --- Renderizado principal ---
  function renderAll() {
    const badge = document.querySelector('.brand-badge');
    if (badge) badge.textContent = state.settings.currencySymbol || 'S/';
    renderHome();
    renderDebtsList();
    renderDebtorsList();
    updateSimulator();
  }

  function renderHome() {
    const today = todayISO();
    const summaries = state.debts.map((d) => ({
      debt: d,
      debtor: state.debtors.find((p) => p.id === d.debtorId),
      summary: Calc.summarizeDebt(d, today)
    }));

    let totalCapital = 0;
    let totalInterest = 0;
    let totalFinal = 0;
    let totalPaid = 0;
    let totalPending = 0;
    let activeLoans = 0;

    for (const item of summaries) {
      totalCapital = Calc.round2(totalCapital + item.summary.principal);
      totalInterest = Calc.round2(totalInterest + item.summary.interestAmount);
      totalFinal = Calc.round2(totalFinal + item.summary.finalAmount);
      totalPaid = Calc.round2(totalPaid + item.summary.paidAmount);
      totalPending = Calc.round2(totalPending + item.summary.pendingAmount);
      if (!item.summary.isSettled) activeLoans += 1;
    }

    $('heroTotalPending').textContent = formatMoney(totalPending);
    $('heroCapital').textContent = formatMoney(totalCapital);
    $('heroInterest').textContent = formatMoney(totalInterest);
    $('heroFinalTotal').textContent = formatMoney(totalFinal);
    $('heroPaidTotal').textContent = formatMoney(totalPaid);
    $('heroActiveBadge').textContent = `${activeLoans} ${activeLoans === 1 ? 'activa' : 'activas'}`;

    const q = ($('homeSearchInput').value || '').trim().toLowerCase();

    // Alertas (vencidas o próximas cuotas pendientes)
    const pendingItems = summaries
      .filter((x) => !x.summary.isSettled)
      .filter((x) => {
        if (!q) return true;
        const d = x.debtor || {};
        return (
          (d.name || '').toLowerCase().includes(q) ||
          (d.dni || '').toLowerCase().includes(q) ||
          (d.phone || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const da = a.summary.nextDue ? a.summary.nextDue.dueDate : a.debt.endDate || '9999-12-31';
        const db = b.summary.nextDue ? b.summary.nextDue.dueDate : b.debt.endDate || '9999-12-31';
        return da.localeCompare(db);
      })
      .slice(0, 5);

    const alertsEl = $('homeAlertsList');
    if (pendingItems.length === 0) {
      alertsEl.innerHTML = `
        <div class="empty-state">
          ${state.debts.length === 0
            ? 'Aún no tienes préstamos registrados. Pulsa <b>+ Nuevo Préstamo</b> para comenzar.'
            : 'No hay cobros pendientes que coincidan con tu búsqueda.'}
        </div>`;
    } else {
      alertsEl.innerHTML = pendingItems.map((item) => renderDebtCardHTML(item)).join('');
      bindDebtCardClicks(alertsEl);
    }

    // Resumen consolidado por persona o entidad
    const debtorSummaries = Calc.summarizeByDebtor(state.debtors, state.debts, today)
      .filter((entry) => {
        if (!q) return true;
        const d = entry.debtor;
        return (
          (d.name || '').toLowerCase().includes(q) ||
          (d.dni || '').toLowerCase().includes(q) ||
          (d.phone || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.totalPending - a.totalPending)
      .slice(0, 6);

    const debtorsSummaryEl = $('homeDebtorsSummary');
    if (debtorSummaries.length === 0) {
      debtorsSummaryEl.innerHTML = `<div class="empty-state">Sin personas o entidades registradas aún.</div>`;
    } else {
      debtorsSummaryEl.innerHTML = debtorSummaries.map((entry) => renderDebtorCardHTML(entry)).join('');
      bindDebtorCardClicks(debtorsSummaryEl);
    }
  }

  function renderDebtCardHTML({ debt, debtor, summary }) {
    const name = debtor ? debtor.name : 'Deudor eliminado';
    const dni = debtor ? debtor.dni : '-';
    const statusLabels = {
      activo: 'Activa',
      vencido: 'Vencida',
      pagado: 'Pagada'
    };
    const nextLabel = summary.isSettled
      ? 'Completado'
      : summary.nextDue
        ? `Próx. cuota: ${formatDateDisplay(summary.nextDue.dueDate)}`
        : `Fin: ${formatDateDisplay(debt.endDate)}`;

    return `
      <article class="item-card" data-debt-id="${escapeHtml(debt.id)}">
        <div class="card-top">
          <div>
            <h3 class="card-title">${escapeHtml(name)}</h3>
            <div class="card-meta">DNI/RUC: ${escapeHtml(dni)} · ${escapeHtml(nextLabel)}</div>
          </div>
          <div class="card-amount-col">
            <div class="card-amount-main">${formatMoney(summary.finalAmount)}</div>
            <span class="pill pill-${summary.status}">${statusLabels[summary.status]}</span>
          </div>
        </div>
        <div class="card-stats">
          <div><span>Capital + %</span><strong>${formatMoney(summary.principal)} (${summary.interestRate}%)</strong></div>
          <div><span>Cuotas</span><strong>${summary.paidInstallments}/${summary.totalInstallments}</strong></div>
          <div><span>Por cobrar</span><strong class="${summary.pendingAmount > 0 ? 'text-danger' : 'text-emerald'}">${formatMoney(summary.pendingAmount)}</strong></div>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${summary.progressPercent}%"></div>
        </div>
      </article>
    `;
  }

  function renderDebtorCardHTML(entry) {
    const d = entry.debtor;
    const typeLabel = d.type === 'entidad' ? 'Entidad' : 'Persona';
    return `
      <article class="item-card" data-debtor-id="${escapeHtml(d.id)}">
        <div class="card-top">
          <div>
            <h3 class="card-title">${escapeHtml(d.name)}</h3>
            <div class="card-meta">DNI/RUC: ${escapeHtml(d.dni)} · Tel: ${escapeHtml(d.phone)}</div>
          </div>
          <div class="card-amount-col">
            <div class="card-amount-main">${formatMoney(entry.totalFinalAmount)}</div>
            <span class="pill pill-${d.type === 'entidad' ? 'entidad' : 'persona'}">${typeLabel}</span>
          </div>
        </div>
        <div class="card-stats">
          <div><span>Deudas</span><strong>${entry.debtsCount} (${entry.activeCount} act.)</strong></div>
          <div><span>Capital + Int.</span><strong>${formatMoney(entry.totalPrincipal)} (${entry.weightedAverageRate}%)</strong></div>
          <div><span>Saldo pend.</span><strong class="${entry.totalPending > 0 ? 'text-danger' : 'text-emerald'}">${formatMoney(entry.totalPending)}</strong></div>
        </div>
      </article>
    `;
  }

  function bindDebtCardClicks(container) {
    container.querySelectorAll('[data-debt-id]').forEach((card) => {
      card.addEventListener('click', () => openDebtDetail(card.getAttribute('data-debt-id')));
    });
  }

  function bindDebtorCardClicks(container) {
    container.querySelectorAll('[data-debtor-id]').forEach((card) => {
      card.addEventListener('click', () => openDebtorDetail(card.getAttribute('data-debtor-id')));
    });
  }

  function renderDebtsList() {
    const today = todayISO();
    const q = ($('debtsSearchInput').value || '').trim().toLowerCase();
    const items = state.debts
      .map((debt) => ({
        debt,
        debtor: state.debtors.find((d) => d.id === debt.debtorId),
        summary: Calc.summarizeDebt(debt, today)
      }))
      .filter((item) => {
        if (debtFilter !== 'all' && item.summary.status !== debtFilter) return false;
        if (!q) return true;
        const d = item.debtor || {};
        return (
          (d.name || '').toLowerCase().includes(q) ||
          (d.dni || '').toLowerCase().includes(q) ||
          (d.phone || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => (b.debt.createdAt || '').localeCompare(a.debt.createdAt || ''));

    const container = $('debtsList');
    if (items.length === 0) {
      container.innerHTML = `<div class="empty-state">No se encontraron deudas con el filtro actual.</div>`;
      return;
    }
    container.innerHTML = items.map((item) => renderDebtCardHTML(item)).join('');
    bindDebtCardClicks(container);
  }

  function renderDebtorsList() {
    const today = todayISO();
    const q = ($('debtorsSearchInput').value || '').trim().toLowerCase();
    const entries = Calc.summarizeByDebtor(state.debtors, state.debts, today)
      .filter((entry) => {
        if (debtorTypeFilter !== 'all' && entry.debtor.type !== debtorTypeFilter) return false;
        if (!q) return true;
        const d = entry.debtor;
        return (
          (d.name || '').toLowerCase().includes(q) ||
          (d.dni || '').toLowerCase().includes(q) ||
          (d.phone || '').toLowerCase().includes(q) ||
          (d.address || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.totalPending - a.totalPending);

    const container = $('debtorsList');
    if (entries.length === 0) {
      container.innerHTML = `<div class="empty-state">No hay personas o entidades registradas todavía.</div>`;
      return;
    }
    container.innerHTML = entries.map((entry) => renderDebtorCardHTML(entry)).join('');
    bindDebtorCardClicks(container);
  }

  // --- Simulador ---
  function updateSimulator() {
    const start = $('simStartDate').value || todayISO();
    const frequency = $('simFrequency').value;
    const count = Math.max(1, parseInt($('simInstallments').value, 10) || 1);
    const endDate = Calc.estimateEndDate(start, count, frequency);

    const res = Calc.calculateLoan({
      principal: $('simPrincipal').value,
      interestRate: $('simRate').value,
      interestMode: $('simMode').value,
      installmentsCount: count,
      frequency,
      startDate: start,
      endDate
    });

    $('simOutPrincipal').textContent = formatMoney(res.principal);
    $('simOutRate').textContent = res.effectiveRate;
    $('simOutInterest').textContent = `+ ${formatMoney(res.interestAmount)}`;
    $('simOutFinal').textContent = formatMoney(res.finalAmount);
    $('simOutCount').textContent = res.installmentsCount;
    $('simOutInstallment').textContent = formatMoney(res.installmentAmount);
    $('simOutEndDate').textContent = formatDateDisplay(endDate);
  }

  // --- Formulario de Préstamo ---
  function populateDebtorSelect(selectedId) {
    const sel = $('debtorSelect');
    const options = ['<option value="__new__">+ Registrar nueva persona o entidad</option>'];
    const sorted = [...state.debtors].sort((a, b) => a.name.localeCompare(b.name));
    for (const d of sorted) {
      options.push(`<option value="${escapeHtml(d.id)}">${escapeHtml(d.name)} (${escapeHtml(d.dni)})</option>`);
    }
    sel.innerHTML = options.join('');
    sel.value = selectedId || '__new__';
    toggleInlineDebtorFields();
  }

  function toggleInlineDebtorFields() {
    const isNew = $('debtorSelect').value === '__new__';
    $('inlineDebtorFields').classList.toggle('hidden', !isNew);
    ['debtorDni', 'debtorName', 'debtorPhone', 'debtorAddress'].forEach((id) => {
      $(id).required = isNew;
    });
  }

  function updateDebtFormLiveCalc() {
    const principal = Number($('debtPrincipal').value) || 0;
    const interestRate = Number($('debtRate').value) || 0;
    const interestMode = $('debtInterestMode').value;
    const installmentsCount = Math.max(1, parseInt($('debtInstallments').value, 10) || 1);
    const frequency = $('debtFrequency').value;
    const startDate = $('debtStartDate').value;
    const endDate = $('debtEndDate').value;

    const calc = Calc.calculateLoan({
      principal,
      interestRate,
      interestMode,
      installmentsCount,
      frequency,
      startDate,
      endDate
    });

    $('liveRateLabel').textContent = `${calc.effectiveRate}%`;
    $('liveInterest').textContent = formatMoney(calc.interestAmount);
    $('liveFinal').textContent = formatMoney(calc.finalAmount);
    $('liveInstallment').textContent = formatMoney(calc.installmentAmount);
  }

  function syncEstimatedEndDate() {
    if (endDateManuallyEdited) return;
    const start = $('debtStartDate').value;
    const count = $('debtInstallments').value;
    const freq = $('debtFrequency').value;
    if (start) {
      $('debtEndDate').value = Calc.estimateEndDate(start, count, freq);
    }
  }

  async function openNewDebtModal(preset = {}) {
    $('debtForm').reset();
    $('debtId').value = preset.id || '';
    $('debtFormTitle').textContent = preset.id ? 'Editar Préstamo' : 'Registrar Nuevo Préstamo';
    endDateManuallyEdited = Boolean(preset.endDate);

    populateDebtorSelect(preset.debtorId || '__new__');
    if (preset.id) {
      $('debtorSelect').disabled = true;
    } else {
      $('debtorSelect').disabled = false;
    }

    pendingDebtorAttachment = null;
    pendingDebtAttachment = null;
    renderAttachmentPreview('debtorAttachmentPreview', null);
    renderAttachmentPreview('debtAttachmentPreview', null);

    const start = preset.startDate || todayISO();
    const freq = preset.frequency || state.settings.defaultFrequency || 'mensual';
    const count = preset.installmentsCount || 4;
    const end = preset.endDate || Calc.estimateEndDate(start, count, freq);

    $('debtPrincipal').value = preset.principal !== undefined ? preset.principal : '';
    $('debtRate').value = preset.interestRate !== undefined ? preset.interestRate : state.settings.defaultInterestRate;
    $('debtInterestMode').value = preset.interestMode || 'total';
    $('debtFrequency').value = freq;
    $('debtInstallments').value = count;
    $('debtStartDate').value = start;
    $('debtEndDate').value = end;
    $('debtNotes').value = preset.notes || '';

    if (preset.attachmentId) {
      const att = await Store.getAttachment(preset.attachmentId).catch(() => null);
      if (att) {
        pendingDebtAttachment = att;
        renderAttachmentPreview('debtAttachmentPreview', att, () => {
          pendingDebtAttachment = null;
          $('debtAttachment').value = '';
          renderAttachmentPreview('debtAttachmentPreview', null);
        });
      }
    }

    updateDebtFormLiveCalc();
    openModal('modalDebtForm');
  }

  async function handleDebtFormSubmit(e) {
    e.preventDefault();
    const existingDebtId = $('debtId').value;
    let debtorId = $('debtorSelect').value;

    // 1. Crear nuevo deudor si corresponde
    if (debtorId === '__new__') {
      const newDebtor = {
        id: Store.generateId('deb'),
        type: $('debtorType').value,
        dni: $('debtorDni').value.trim(),
        name: $('debtorName').value.trim(),
        phone: $('debtorPhone').value.trim(),
        address: $('debtorAddress').value.trim(),
        notes: '',
        attachmentId: pendingDebtorAttachment ? pendingDebtorAttachment.id : null,
        createdAt: new Date().toISOString()
      };
      if (pendingDebtorAttachment) {
        await Store.saveAttachment(pendingDebtorAttachment).catch(() => {});
      }
      state.debtors.push(newDebtor);
      debtorId = newDebtor.id;
    }

    // 2. Generar cálculo y cronograma
    const principal = Number($('debtPrincipal').value);
    const interestRate = Number($('debtRate').value);
    const interestMode = $('debtInterestMode').value;
    const frequency = $('debtFrequency').value;
    const installmentsCount = Math.max(1, parseInt($('debtInstallments').value, 10) || 1);
    const startDate = $('debtStartDate').value;
    const endDate = $('debtEndDate').value;

    const generated = Calc.generateSchedule({
      principal,
      interestRate,
      interestMode,
      installmentsCount,
      frequency,
      startDate,
      endDate
    });

    if (pendingDebtAttachment) {
      await Store.saveAttachment(pendingDebtAttachment).catch(() => {});
    }

    if (existingDebtId) {
      const idx = state.debts.findIndex((d) => d.id === existingDebtId);
      if (idx !== -1) {
        const prev = state.debts[idx];
        // Conservar estado de cuotas pagadas si coincide el número de cuotas y el monto final no cambió
        const samePlan =
          prev.schedule &&
          prev.schedule.length === generated.schedule.length &&
          Math.abs((prev.finalAmount || 0) - generated.finalAmount) < 0.02;

        const schedule = samePlan
          ? generated.schedule.map((item, i) => ({
              ...item,
              paid: prev.schedule[i].paid,
              paidAmount: prev.schedule[i].paidAmount,
              paidAt: prev.schedule[i].paidAt
            }))
          : generated.schedule;

        state.debts[idx] = {
          ...prev,
          debtorId: prev.debtorId,
          principal: generated.principal,
          interestRate: generated.interestRate,
          interestMode: generated.interestMode,
          effectiveRate: generated.effectiveRate,
          interestAmount: generated.interestAmount,
          finalAmount: generated.finalAmount,
          installmentsCount: generated.installmentsCount,
          frequency,
          startDate,
          endDate,
          notes: $('debtNotes').value.trim(),
          attachmentId: pendingDebtAttachment ? pendingDebtAttachment.id : null,
          schedule
        };
      }
      showToast('Préstamo actualizado');
    } else {
      state.debts.push({
        id: Store.generateId('loan'),
        debtorId,
        principal: generated.principal,
        interestRate: generated.interestRate,
        interestMode: generated.interestMode,
        effectiveRate: generated.effectiveRate,
        interestAmount: generated.interestAmount,
        finalAmount: generated.finalAmount,
        installmentsCount: generated.installmentsCount,
        frequency,
        startDate,
        endDate,
        notes: $('debtNotes').value.trim(),
        attachmentId: pendingDebtAttachment ? pendingDebtAttachment.id : null,
        schedule: generated.schedule,
        createdAt: new Date().toISOString()
      });
      showToast('Préstamo registrado correctamente');
    }

    persist();
    closeModal('modalDebtForm');
    renderAll();
  }

  // --- Formulario de Persona / Entidad ---
  async function openDebtorFormModal(debtor = null) {
    $('debtorForm').reset();
    $('editDebtorId').value = debtor ? debtor.id : '';
    $('debtorFormTitle').textContent = debtor ? 'Editar Persona / Entidad' : 'Registrar Persona / Entidad';
    pendingEditDebtorAttachment = null;
    renderAttachmentPreview('editDebtorAttachmentPreview', null);

    if (debtor) {
      $('editDebtorType').value = debtor.type || 'persona';
      $('editDebtorDni').value = debtor.dni || '';
      $('editDebtorName').value = debtor.name || '';
      $('editDebtorPhone').value = debtor.phone || '';
      $('editDebtorAddress').value = debtor.address || '';
      $('editDebtorNotes').value = debtor.notes || '';
      if (debtor.attachmentId) {
        const att = await Store.getAttachment(debtor.attachmentId).catch(() => null);
        if (att) {
          pendingEditDebtorAttachment = att;
          renderAttachmentPreview('editDebtorAttachmentPreview', att, () => {
            pendingEditDebtorAttachment = null;
            $('editDebtorAttachment').value = '';
            renderAttachmentPreview('editDebtorAttachmentPreview', null);
          });
        }
      }
    }
    openModal('modalDebtorForm');
  }

  async function handleDebtorFormSubmit(e) {
    e.preventDefault();
    const id = $('editDebtorId').value;

    if (pendingEditDebtorAttachment) {
      await Store.saveAttachment(pendingEditDebtorAttachment).catch(() => {});
    }

    const payload = {
      type: $('editDebtorType').value,
      dni: $('editDebtorDni').value.trim(),
      name: $('editDebtorName').value.trim(),
      phone: $('editDebtorPhone').value.trim(),
      address: $('editDebtorAddress').value.trim(),
      notes: $('editDebtorNotes').value.trim(),
      attachmentId: pendingEditDebtorAttachment ? pendingEditDebtorAttachment.id : null
    };

    if (id) {
      const idx = state.debtors.findIndex((d) => d.id === id);
      if (idx !== -1) {
        state.debtors[idx] = { ...state.debtors[idx], ...payload };
      }
      showToast('Datos actualizados');
    } else {
      state.debtors.push({
        id: Store.generateId('deb'),
        ...payload,
        createdAt: new Date().toISOString()
      });
      showToast('Persona / Entidad registrada');
    }

    persist();
    closeModal('modalDebtorForm');
    renderAll();
  }

  // --- Detalle de Deuda y Pago de Cuotas ---
  async function openDebtDetail(debtId) {
    const debt = state.debts.find((d) => d.id === debtId);
    if (!debt) return;
    const debtor = state.debtors.find((d) => d.id === debt.debtorId) || {};
    const today = todayISO();
    const summary = Calc.summarizeDebt(debt, today);

    $('detailDebtTitle').textContent = debtor.name ? `Deuda · ${debtor.name}` : 'Detalle de Deuda';

    let attHtml = '';
    if (debt.attachmentId) {
      const att = await Store.getAttachment(debt.attachmentId).catch(() => null);
      if (att) {
        const isImg = att.type && att.type.startsWith('image/');
        attHtml = `
          <div class="attachment-preview" style="margin-bottom:12px;">
            ${isImg ? `<img src="${att.dataUrl}" alt="Adjunto" />` : `<span>📄</span>`}
            <div style="flex:1;">
              <strong>Comprobante adjunto</strong>
              <div class="muted" style="margin:0; font-size:11px;">${escapeHtml(att.name)}</div>
            </div>
            <a class="btn-secondary btn-sm" href="${att.dataUrl}" download="${escapeHtml(att.name)}">Ver/Bajar</a>
          </div>
        `;
      }
    }

    const waPhone = cleanPhoneForWhatsApp(debtor.phone);
    const waText = encodeURIComponent(
      `Hola ${debtor.name || ''}, te comparto el resumen de tu préstamo:\n` +
      `• Monto prestado: ${formatMoney(summary.principal)}\n` +
      `• Interés (${summary.interestRate}%): ${formatMoney(summary.interestAmount)}\n` +
      `• Monto final: ${formatMoney(summary.finalAmount)}\n` +
      `• Pagado: ${formatMoney(summary.paidAmount)}\n` +
      `• Saldo pendiente: ${formatMoney(summary.pendingAmount)}\n` +
      (summary.nextDue ? `• Próxima cuota (#${summary.nextDue.number}): ${formatMoney(summary.nextDue.amount - (summary.nextDue.paidAmount || 0))} el ${formatDateDisplay(summary.nextDue.dueDate)}` : '')
    );

    const scheduleRows = (debt.schedule || []).map((item, idx) => {
      const paidAmt = Calc.round2(item.paidAmount || (item.paid ? item.amount : 0));
      const isPaid = item.paid || paidAmt >= item.amount - 0.01;
      const isOverdue = !isPaid && item.dueDate && item.dueDate < today;
      const cls = isPaid ? 'paid' : isOverdue ? 'overdue' : '';
      const remaining = Math.max(0, Calc.round2(item.amount - paidAmt));

      return `
        <div class="schedule-row ${cls}">
          <div>
            <strong>Cuota #${item.number}</strong> · <span>${formatDateDisplay(item.dueDate)}</span>
            <div class="muted" style="margin:0; font-size:12px;">
              ${isPaid ? `Pagada (${formatMoney(item.amount)})` : paidAmt > 0 ? `Abonado ${formatMoney(paidAmt)} · Falta ${formatMoney(remaining)}` : `Por pagar: ${formatMoney(item.amount)}`}
            </div>
          </div>
          <div style="display:flex; gap:6px; align-items:center;">
            ${!isPaid ? `<button class="btn-ghost btn-sm" data-partial-idx="${idx}">Abonar</button>` : ''}
            <button class="btn-sm ${isPaid ? 'btn-secondary' : 'btn-primary'}" data-toggle-idx="${idx}">
              ${isPaid ? 'Desmarcar' : 'Pagar'}
            </button>
          </div>
        </div>
      `;
    }).join('');

    $('detailDebtBody').innerHTML = `
      <div class="detail-summary-grid">
        <div><span>Persona / Entidad</span><strong>${escapeHtml(debtor.name || '-')}</strong></div>
        <div><span>DNI / RUC</span><strong>${escapeHtml(debtor.dni || '-')}</strong></div>
        <div><span>Teléfono</span><strong>${escapeHtml(debtor.phone || '-')}</strong></div>
        <div><span>Dirección</span><strong>${escapeHtml(debtor.address || '-')}</strong></div>
        <div><span>Capital Prestado</span><strong>${formatMoney(summary.principal)}</strong></div>
        <div><span>Porcentaje Aplicado</span><strong>${summary.interestRate}% (${debt.interestMode === 'mensual' ? 'Mensual' : 'Total'})</strong></div>
        <div><span>Interés Calculado</span><strong class="text-emerald">+ ${formatMoney(summary.interestAmount)}</strong></div>
        <div><span>Monto Final de la Deuda</span><strong>${formatMoney(summary.finalAmount)}</strong></div>
        <div><span>Fecha Inicio</span><strong>${formatDateDisplay(debt.startDate)}</strong></div>
        <div><span>Fecha Fin</span><strong>${formatDateDisplay(debt.endDate)}</strong></div>
        <div><span>Total Pagado</span><strong class="text-emerald">${formatMoney(summary.paidAmount)}</strong></div>
        <div><span>Saldo Pendiente</span><strong class="${summary.pendingAmount > 0 ? 'text-danger' : 'text-emerald'}">${formatMoney(summary.pendingAmount)}</strong></div>
      </div>

      ${debt.notes ? `<p class="muted" style="margin-bottom:12px;">📝 <b>Notas:</b> ${escapeHtml(debt.notes)}</p>` : ''}
      ${attHtml}

      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px;">
        ${waPhone ? `<a class="btn-primary btn-sm" href="https://wa.me/${waPhone}?text=${waText}" target="_blank" rel="noopener">💬 Enviar por WhatsApp</a>` : ''}
        ${debtor.phone ? `<a class="btn-secondary btn-sm" href="tel:${escapeHtml(debtor.phone)}">📞 Llamar</a>` : ''}
        <button id="btnEditThisDebt" class="btn-secondary btn-sm">✏️ Editar</button>
        <button id="btnDeleteThisDebt" class="btn-danger btn-sm">🗑️ Eliminar</button>
      </div>

      <div class="form-section-title">Cronograma de Cuotas (${summary.paidInstallments}/${summary.totalInstallments})</div>
      <div class="schedule-list">${scheduleRows}</div>
    `;

    // Acciones de cuotas
    $('detailDebtBody').querySelectorAll('[data-toggle-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-toggle-idx'), 10);
        const item = debt.schedule[idx];
        if (!item) return;
        const wasPaid = item.paid || (item.paidAmount || 0) >= item.amount - 0.01;
        if (wasPaid) {
          item.paid = false;
          item.paidAmount = 0;
          item.paidAt = null;
        } else {
          item.paid = true;
          item.paidAmount = item.amount;
          item.paidAt = todayISO();
        }
        persist();
        renderAll();
        openDebtDetail(debt.id);
      });
    });

    $('detailDebtBody').querySelectorAll('[data-partial-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-partial-idx'), 10);
        const item = debt.schedule[idx];
        if (!item) return;
        const remaining = Calc.round2(item.amount - (item.paidAmount || 0));
        const input = prompt(`Abono para Cuota #${item.number} (falta ${formatMoney(remaining)}):`, remaining.toFixed(2));
        if (input === null) return;
        const amt = Number(input);
        if (!Number.isFinite(amt) || amt <= 0) {
          showToast('Ingresa un monto válido mayor a 0');
          return;
        }
        const nextPaid = Calc.round2((item.paidAmount || 0) + amt);
        item.paidAmount = Math.min(item.amount, nextPaid);
        item.paid = item.paidAmount >= item.amount - 0.01;
        item.paidAt = todayISO();
        persist();
        renderAll();
        openDebtDetail(debt.id);
      });
    });

    $('btnEditThisDebt').onclick = () => {
      closeModal('modalDebtDetail');
      openNewDebtModal(debt);
    };

    $('btnDeleteThisDebt').onclick = async () => {
      if (!confirm('¿Seguro que deseas eliminar este préstamo? Esta acción no se puede deshacer.')) return;
      if (debt.attachmentId) await Store.deleteAttachment(debt.attachmentId).catch(() => {});
      state.debts = state.debts.filter((d) => d.id !== debt.id);
      persist();
      closeModal('modalDebtDetail');
      renderAll();
      showToast('Préstamo eliminado');
    };

    openModal('modalDebtDetail');
  }

  // --- Detalle de Persona o Entidad (con consolidado de todas sus deudas) ---
  async function openDebtorDetail(debtorId) {
    const today = todayISO();
    const entries = Calc.summarizeByDebtor(state.debtors, state.debts, today);
    const entry = entries.find((e) => e.debtor.id === debtorId);
    if (!entry) return;
    const d = entry.debtor;

    $('detailDebtorTitle').textContent = d.name;

    let attHtml = '';
    if (d.attachmentId) {
      const att = await Store.getAttachment(d.attachmentId).catch(() => null);
      if (att) {
        const isImg = att.type && att.type.startsWith('image/');
        attHtml = `
          <div class="attachment-preview" style="margin-bottom:12px;">
            ${isImg ? `<img src="${att.dataUrl}" alt="Documento" />` : `<span>📄</span>`}
            <div style="flex:1;">
              <strong>Documento adjunto (DNI/RUC)</strong>
              <div class="muted" style="margin:0; font-size:11px;">${escapeHtml(att.name)}</div>
            </div>
            <a class="btn-secondary btn-sm" href="${att.dataUrl}" download="${escapeHtml(att.name)}">Ver/Bajar</a>
          </div>
        `;
      }
    }

    const loansHtml = entry.debts.length === 0
      ? `<div class="empty-state">Esta ${d.type === 'entidad' ? 'entidad' : 'persona'} no tiene préstamos aún.</div>`
      : entry.debts.map(({ debt, summary }) => renderDebtCardHTML({ debt, debtor: d, summary })).join('');

    $('detailDebtorBody').innerHTML = `
      <div class="detail-summary-grid">
        <div><span>Tipo</span><strong>${d.type === 'entidad' ? 'Entidad / Empresa' : 'Persona'}</strong></div>
        <div><span>DNI / RUC</span><strong>${escapeHtml(d.dni)}</strong></div>
        <div><span>Teléfono</span><strong>${escapeHtml(d.phone)}</strong></div>
        <div><span>Dirección</span><strong>${escapeHtml(d.address)}</strong></div>
        <div><span>Capital Total Prestado</span><strong>${formatMoney(entry.totalPrincipal)}</strong></div>
        <div><span>Interés Total (% prom: ${entry.weightedAverageRate}%)</span><strong class="text-emerald">+ ${formatMoney(entry.totalInterest)}</strong></div>
        <div><span>Monto Final Total</span><strong>${formatMoney(entry.totalFinalAmount)}</strong></div>
        <div><span>Saldo Total Pendiente</span><strong class="${entry.totalPending > 0 ? 'text-danger' : 'text-emerald'}">${formatMoney(entry.totalPending)}</strong></div>
      </div>

      ${d.notes ? `<p class="muted" style="margin-bottom:12px;">📝 <b>Referencias:</b> ${escapeHtml(d.notes)}</p>` : ''}
      ${attHtml}

      <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px;">
        <button id="btnNewLoanForDebtor" class="btn-primary btn-sm">+ Nuevo Préstamo</button>
        ${d.phone ? `<a class="btn-secondary btn-sm" href="tel:${escapeHtml(d.phone)}">📞 Llamar</a>` : ''}
        <button id="btnEditThisDebtor" class="btn-secondary btn-sm">✏️ Editar Datos</button>
        <button id="btnDeleteThisDebtor" class="btn-danger btn-sm">🗑️ Eliminar</button>
      </div>

      <div class="form-section-title">Deudas registradas (${entry.debtsCount})</div>
      <div id="debtorDetailLoans" class="card-list">${loansHtml}</div>
    `;

    bindDebtCardClicks($('debtorDetailLoans'));

    $('btnNewLoanForDebtor').onclick = () => {
      closeModal('modalDebtorDetail');
      openNewDebtModal({ debtorId: d.id });
    };

    $('btnEditThisDebtor').onclick = () => {
      closeModal('modalDebtorDetail');
      openDebtorFormModal(d);
    };

    $('btnDeleteThisDebtor').onclick = async () => {
      const msg = entry.debtsCount > 0
        ? `Esta persona/entidad tiene ${entry.debtsCount} deuda(s). ¿Eliminar persona y todas sus deudas?`
        : '¿Eliminar esta persona/entidad?';
      if (!confirm(msg)) return;
      if (d.attachmentId) await Store.deleteAttachment(d.attachmentId).catch(() => {});
      state.debts = state.debts.filter((loan) => loan.debtorId !== d.id);
      state.debtors = state.debtors.filter((p) => p.id !== d.id);
      persist();
      closeModal('modalDebtorDetail');
      renderAll();
      showToast('Registro eliminado');
    };

    openModal('modalDebtorDetail');
  }

  // --- Datos de demostración ---
  function loadDemoData() {
    const today = todayISO();
    const d1Id = Store.generateId('deb');
    const d2Id = Store.generateId('deb');
    const d3Id = Store.generateId('deb');

    const s1Start = Calc.addDays(today, -35);
    const s1End = Calc.estimateEndDate(s1Start, 4, 'mensual');
    const loan1 = Calc.generateSchedule({
      principal: 1500,
      interestRate: 20,
      interestMode: 'total',
      installmentsCount: 4,
      frequency: 'mensual',
      startDate: s1Start,
      endDate: s1End
    });
    loan1.schedule[0].paid = true;
    loan1.schedule[0].paidAmount = loan1.schedule[0].amount;
    loan1.schedule[0].paidAt = Calc.addDays(today, -5);

    const s2Start = Calc.addDays(today, -20);
    const s2End = Calc.estimateEndDate(s2Start, 2, 'quincenal');
    const loan2 = Calc.generateSchedule({
      principal: 600,
      interestRate: 15,
      interestMode: 'total',
      installmentsCount: 2,
      frequency: 'quincenal',
      startDate: s2Start,
      endDate: s2End
    });

    const s3Start = Calc.addDays(today, -10);
    const s3End = Calc.estimateEndDate(s3Start, 6, 'mensual');
    const loan3 = Calc.generateSchedule({
      principal: 5000,
      interestRate: 18,
      interestMode: 'total',
      installmentsCount: 6,
      frequency: 'mensual',
      startDate: s3Start,
      endDate: s3End
    });

    state.debtors = [
      {
        id: d1Id,
        type: 'persona',
        dni: '72458910',
        name: 'Carlos Mendoza Quispe',
        phone: '987654321',
        address: 'Av. Los Próceres 450, Lima',
        notes: 'Cliente puntual',
        createdAt: new Date().toISOString()
      },
      {
        id: d2Id,
        type: 'entidad',
        dni: '20601234561',
        name: 'Bodega & Distribuidora El Sol SAC',
        phone: '945112233',
        address: 'Jr. Unión 214, Callao',
        notes: 'Capital de trabajo',
        createdAt: new Date().toISOString()
      },
      {
        id: d3Id,
        type: 'persona',
        dni: '45891230',
        name: 'Lucía Paredes Vega',
        phone: '912334455',
        address: 'Calle Las Flores 128, Surco',
        notes: '',
        createdAt: new Date().toISOString()
      }
    ];

    state.debts = [
      {
        id: Store.generateId('loan'),
        debtorId: d1Id,
        ...loan1,
        frequency: 'mensual',
        notes: 'Préstamo personal cuota mensual',
        createdAt: new Date().toISOString()
      },
      {
        id: Store.generateId('loan'),
        debtorId: d1Id,
        ...loan2,
        frequency: 'quincenal',
        notes: 'Segundo préstamo quincenal',
        createdAt: new Date().toISOString()
      },
      {
        id: Store.generateId('loan'),
        debtorId: d2Id,
        ...loan3,
        frequency: 'mensual',
        notes: 'Línea de crédito mercadería',
        createdAt: new Date().toISOString()
      }
    ];

    persist();
    renderAll();
    closeModal('modalSettings');
    showToast('Datos de demostración cargados');
  }

  // --- Descargas ---
  function triggerDownload(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // --- Eventos e inicialización ---
  function bindEvents() {
    // Navegación
    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
    });
    document.querySelectorAll('[data-nav]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.getAttribute('data-nav')));
    });

    // Cerrar modales
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close')));
    });
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.classList.add('hidden');
      });
    });

    // Acciones rápidas
    $('fabNewDebt').addEventListener('click', () => openNewDebtModal());
    $('btnQuickNewDebt').addEventListener('click', () => openNewDebtModal());
    $('btnQuickNewDebtor').addEventListener('click', () => openDebtorFormModal());
    $('btnQuickCalc').addEventListener('click', () => switchTab('calc'));

    // Búsquedas y filtros
    $('homeSearchInput').addEventListener('input', renderHome);
    $('debtsSearchInput').addEventListener('input', renderDebtsList);
    $('debtorsSearchInput').addEventListener('input', renderDebtorsList);

    $('debtsFilterChips').querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('debtsFilterChips').querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        debtFilter = chip.getAttribute('data-filter');
        renderDebtsList();
      });
    });

    $('debtorsFilterChips').querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        $('debtorsFilterChips').querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        debtorTypeFilter = chip.getAttribute('data-type');
        renderDebtorsList();
      });
    });

    // Simulador
    ['simPrincipal', 'simRate', 'simMode', 'simInstallments', 'simFrequency', 'simStartDate'].forEach((id) => {
      $(id).addEventListener('input', updateSimulator);
      $(id).addEventListener('change', updateSimulator);
    });
    $('btnSimToDebt').addEventListener('click', () => {
      const start = $('simStartDate').value || todayISO();
      const count = Math.max(1, parseInt($('simInstallments').value, 10) || 1);
      const freq = $('simFrequency').value;
      openNewDebtModal({
        principal: Number($('simPrincipal').value) || 0,
        interestRate: Number($('simRate').value) || 0,
        interestMode: $('simMode').value,
        installmentsCount: count,
        frequency: freq,
        startDate: start,
        endDate: Calc.estimateEndDate(start, count, freq)
      });
    });

    // Formulario de Préstamo
    $('debtorSelect').addEventListener('change', toggleInlineDebtorFields);
    ['debtPrincipal', 'debtRate', 'debtInterestMode', 'debtInstallments', 'debtFrequency', 'debtStartDate', 'debtEndDate'].forEach((id) => {
      $(id).addEventListener('input', () => {
        if (id === 'debtEndDate') endDateManuallyEdited = true;
        if (id === 'debtInstallments' || id === 'debtFrequency' || id === 'debtStartDate') {
          syncEstimatedEndDate();
        }
        updateDebtFormLiveCalc();
      });
      $(id).addEventListener('change', () => {
        if (id === 'debtEndDate') endDateManuallyEdited = true;
        if (id === 'debtInstallments' || id === 'debtFrequency' || id === 'debtStartDate') {
          syncEstimatedEndDate();
        }
        updateDebtFormLiveCalc();
      });
    });

    $('debtForm').addEventListener('submit', handleDebtFormSubmit);
    $('debtorForm').addEventListener('submit', handleDebtorFormSubmit);

    // Adjuntos
    $('debtorAttachment').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      pendingDebtorAttachment = await readFileAsAttachment(file);
      renderAttachmentPreview('debtorAttachmentPreview', pendingDebtorAttachment, () => {
        pendingDebtorAttachment = null;
        $('debtorAttachment').value = '';
        renderAttachmentPreview('debtorAttachmentPreview', null);
      });
    });

    $('debtAttachment').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      pendingDebtAttachment = await readFileAsAttachment(file);
      renderAttachmentPreview('debtAttachmentPreview', pendingDebtAttachment, () => {
        pendingDebtAttachment = null;
        $('debtAttachment').value = '';
        renderAttachmentPreview('debtAttachmentPreview', null);
      });
    });

    $('editDebtorAttachment').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      pendingEditDebtorAttachment = await readFileAsAttachment(file);
      renderAttachmentPreview('editDebtorAttachmentPreview', pendingEditDebtorAttachment, () => {
        pendingEditDebtorAttachment = null;
        $('editDebtorAttachment').value = '';
        renderAttachmentPreview('editDebtorAttachmentPreview', null);
      });
    });

    // Ajustes y respaldos
    $('btnOpenSettings').addEventListener('click', () => {
      $('settingCurrency').value = `${state.settings.currencySymbol}|${state.settings.currencyCode}`;
      $('settingDefaultRate').value = state.settings.defaultInterestRate;
      openModal('modalSettings');
    });

    $('btnSaveSettings').addEventListener('click', () => {
      const [sym, code] = $('settingCurrency').value.split('|');
      state.settings.currencySymbol = sym;
      state.settings.currencyCode = code;
      state.settings.defaultInterestRate = Number($('settingDefaultRate').value) || 0;
      persist();
      renderAll();
      closeModal('modalSettings');
      showToast('Preferencias guardadas');
    });

    $('btnExportCSV').addEventListener('click', () => {
      const csv = Store.buildCSV(state, Calc);
      triggerDownload(`cobranzas_${todayISO()}.csv`, csv, 'text/csv;charset=utf-8;');
      showToast('Reporte CSV descargado');
    });

    $('btnExportJSON').addEventListener('click', async () => {
      const json = await Store.exportBackupJSON(state);
      triggerDownload(`respaldo_cobranzas_${todayISO()}.json`, json, 'application/json');
      showToast('Respaldo descargado');
    });

    $('inputImportJSON').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        state = await Store.importBackupJSON(text);
        renderAll();
        closeModal('modalSettings');
        showToast('Respaldo restaurado correctamente');
      } catch (err) {
        alert('No se pudo importar el respaldo: ' + err.message);
      }
      e.target.value = '';
    });

    $('btnLoadDemo').addEventListener('click', loadDemoData);

    $('btnClearAll').addEventListener('click', () => {
      if (!confirm('¿Estás seguro de borrar todas las personas y deudas?')) return;
      state = JSON.parse(JSON.stringify(Store.DEFAULT_STATE));
      persist();
      renderAll();
      closeModal('modalSettings');
      showToast('Todos los datos fueron borrados');
    });

    // PWA Install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      $('btnInstallPwa').classList.remove('hidden');
    });

    $('btnInstallPwa').addEventListener('click', async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      $('btnInstallPwa').classList.add('hidden');
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  function init() {
    $('simStartDate').value = todayISO();
    bindEvents();
    renderAll();
    registerServiceWorker();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
