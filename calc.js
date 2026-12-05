/**
 * Motor de cálculo financiero para préstamos y cobranzas.
 * Diseñado como módulo puro compatible con navegador (window.DebtCalc) y pruebas automatizadas.
 */
(function (root) {
  'use strict';

  function round2(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.round((num + Number.EPSILON) * 100) / 100;
  }

  function parseISODate(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return null;
    const parts = dateStr.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return null;
    const [year, month, day] = parts;
    return new Date(year, month - 1, day, 12, 0, 0, 0);
  }

  function formatISODate(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function addDays(dateStr, days) {
    const base = parseISODate(dateStr);
    if (!base) return dateStr;
    const copy = new Date(base.getTime());
    copy.setDate(copy.getDate() + days);
    return formatISODate(copy);
  }

  function addMonths(dateStr, months) {
    const base = parseISODate(dateStr);
    if (!base) return dateStr;
    const targetMonth = base.getMonth() + months;
    const day = base.getDate();
    const copy = new Date(base.getFullYear(), targetMonth, 1, 12, 0, 0, 0);
    const maxDay = new Date(copy.getFullYear(), copy.getMonth() + 1, 0).getDate();
    copy.setDate(Math.min(day, maxDay));
    return formatISODate(copy);
  }

  function diffDays(startStr, endStr) {
    const start = parseISODate(startStr);
    const end = parseISODate(endStr);
    if (!start || !end) return 0;
    const msPerDay = 24 * 60 * 60 * 1000;
    return Math.round((end.getTime() - start.getTime()) / msPerDay);
  }

  function estimateEndDate(startDate, installmentsCount, frequency) {
    const count = Math.max(1, parseInt(installmentsCount, 10) || 1);
    if (!startDate) return '';
    switch (frequency) {
      case 'diario':
        return addDays(startDate, count);
      case 'semanal':
        return addDays(startDate, count * 7);
      case 'quincenal':
        return addDays(startDate, count * 15);
      case 'mensual':
        return addMonths(startDate, count);
      case 'unico':
      default:
        return addMonths(startDate, 1);
    }
  }

  /**
   * Calcula los montos de una deuda.
   * @param {Object} params
   * @param {number} params.principal - Monto prestado (capital)
   * @param {number} params.interestRate - Porcentaje aplicado (%)
   * @param {string} [params.interestMode='total'] - 'total' (% directo sobre el capital) o 'mensual' (% mensual prorrateado por plazo)
   * @param {number} [params.installmentsCount=1] - Número de cuotas
   * @param {string} [params.startDate] - Fecha inicio YYYY-MM-DD
   * @param {string} [params.endDate] - Fecha fin YYYY-MM-DD
   * @param {string} [params.frequency='mensual'] - Frecuencia de cuotas
   */
  function calculateLoan(params) {
    const principal = Math.max(0, round2(params.principal || 0));
    const interestRate = Math.max(0, Number(params.interestRate) || 0);
    const interestMode = params.interestMode === 'mensual' ? 'mensual' : 'total';
    const installmentsCount = Math.max(1, parseInt(params.installmentsCount, 10) || 1);
    const frequency = params.frequency || 'mensual';

    let effectiveRate = interestRate;
    let monthsFactor = 1;

    if (interestMode === 'mensual') {
      if (params.startDate && params.endDate) {
        const days = Math.max(1, diffDays(params.startDate, params.endDate));
        monthsFactor = days / 30;
      } else {
        switch (frequency) {
          case 'diario':
            monthsFactor = installmentsCount / 30;
            break;
          case 'semanal':
            monthsFactor = (installmentsCount * 7) / 30;
            break;
          case 'quincenal':
            monthsFactor = (installmentsCount * 15) / 30;
            break;
          case 'mensual':
          default:
            monthsFactor = installmentsCount;
            break;
        }
      }
      effectiveRate = interestRate * monthsFactor;
    }

    const interestAmount = round2((principal * effectiveRate) / 100);
    const finalAmount = round2(principal + interestAmount);
    const baseInstallment = round2(finalAmount / installmentsCount);

    return {
      principal,
      interestRate,
      interestMode,
      effectiveRate: round2(effectiveRate),
      interestAmount,
      finalAmount,
      installmentsCount,
      installmentAmount: baseInstallment
    };
  }

  /**
   * Genera el cronograma de cuotas distribuyendo centavos residuales en la última cuota
   * para que la suma exacta de cuotas sea igual a finalAmount.
   */
  function generateSchedule(params) {
    const calc = calculateLoan(params);
    const count = calc.installmentsCount;
    const startDate = params.startDate || formatISODate(new Date());
    const endDate = params.endDate || estimateEndDate(startDate, count, params.frequency || 'mensual');
    const frequency = params.frequency || 'mensual';

    const schedule = [];
    let accumulated = 0;

    for (let i = 1; i <= count; i++) {
      let dueDate;
      if (i === count && endDate) {
        dueDate = endDate;
      } else if (frequency === 'diario') {
        dueDate = addDays(startDate, i);
      } else if (frequency === 'semanal') {
        dueDate = addDays(startDate, i * 7);
      } else if (frequency === 'quincenal') {
        dueDate = addDays(startDate, i * 15);
      } else if (frequency === 'mensual') {
        dueDate = addMonths(startDate, i);
      } else if (startDate && endDate) {
        const totalDays = Math.max(1, diffDays(startDate, endDate));
        dueDate = addDays(startDate, Math.round((totalDays * i) / count));
      } else {
        dueDate = endDate || startDate;
      }

      let amount;
      if (i === count) {
        amount = round2(calc.finalAmount - accumulated);
      } else {
        amount = calc.installmentAmount;
        accumulated = round2(accumulated + amount);
      }

      schedule.push({
        number: i,
        dueDate,
        amount,
        paidAmount: 0,
        paid: false,
        paidAt: null
      });
    }

    return {
      ...calc,
      startDate,
      endDate,
      schedule
    };
  }

  /**
   * Calcula el estado actual de una deuda (pagado, saldo, vencimiento, progreso).
   */
  function summarizeDebt(debt, todayStr) {
    const today = todayStr || formatISODate(new Date());
    const calc = calculateLoan(debt);
    const schedule = Array.isArray(debt.schedule) ? debt.schedule : [];

    let paidTotal = 0;
    let paidInstallments = 0;
    let overdueInstallments = 0;
    let nextDue = null;

    for (const item of schedule) {
      const itemPaid = round2(item.paidAmount || (item.paid ? item.amount : 0));
      paidTotal = round2(paidTotal + Math.min(itemPaid, item.amount));
      const isPaid = item.paid || itemPaid >= item.amount - 0.01;
      if (isPaid) {
        paidInstallments += 1;
      } else {
        if (!nextDue || (item.dueDate && item.dueDate < nextDue.dueDate)) {
          nextDue = item;
        }
        if (item.dueDate && item.dueDate < today) {
          overdueInstallments += 1;
        }
      }
    }

    if (schedule.length === 0 && Array.isArray(debt.payments)) {
      paidTotal = round2(debt.payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0));
    }

    const finalAmount = round2(debt.finalAmount || calc.finalAmount);
    const pendingAmount = Math.max(0, round2(finalAmount - paidTotal));
    const isSettled = pendingAmount <= 0.01;
    const isOverdue = !isSettled && (overdueInstallments > 0 || (debt.endDate && debt.endDate < today));
    const progressPercent = finalAmount > 0 ? Math.min(100, Math.round((paidTotal / finalAmount) * 100)) : 100;

    return {
      principal: round2(debt.principal || calc.principal),
      interestRate: Number(debt.interestRate) || 0,
      effectiveRate: calc.effectiveRate,
      interestAmount: round2(debt.interestAmount !== undefined ? debt.interestAmount : calc.interestAmount),
      finalAmount,
      paidAmount: paidTotal,
      pendingAmount,
      paidInstallments,
      totalInstallments: schedule.length || calc.installmentsCount,
      overdueInstallments,
      nextDue,
      isSettled,
      isOverdue,
      status: isSettled ? 'pagado' : isOverdue ? 'vencido' : 'activo',
      progressPercent
    };
  }

  /**
   * Consolida todas las deudas por persona o entidad.
   */
  function summarizeByDebtor(debtors, debts, todayStr) {
    const today = todayStr || formatISODate(new Date());
    const byId = new Map();

    for (const debtor of debtors) {
      byId.set(debtor.id, {
        debtor,
        debtsCount: 0,
        activeCount: 0,
        settledCount: 0,
        overdueCount: 0,
        totalPrincipal: 0,
        totalInterest: 0,
        totalFinalAmount: 0,
        totalPaid: 0,
        totalPending: 0,
        weightedAverageRate: 0,
        debts: []
      });
    }

    for (const debt of debts) {
      const entry = byId.get(debt.debtorId);
      if (!entry) continue;
      const summary = summarizeDebt(debt, today);
      entry.debtsCount += 1;
      if (summary.isSettled) entry.settledCount += 1;
      else entry.activeCount += 1;
      if (summary.isOverdue) entry.overdueCount += 1;

      entry.totalPrincipal = round2(entry.totalPrincipal + summary.principal);
      entry.totalInterest = round2(entry.totalInterest + summary.interestAmount);
      entry.totalFinalAmount = round2(entry.totalFinalAmount + summary.finalAmount);
      entry.totalPaid = round2(entry.totalPaid + summary.paidAmount);
      entry.totalPending = round2(entry.totalPending + summary.pendingAmount);
      entry.debts.push({ debt, summary });
    }

    for (const entry of byId.values()) {
      entry.weightedAverageRate = entry.totalPrincipal > 0
        ? round2((entry.totalInterest / entry.totalPrincipal) * 100)
        : 0;
    }

    return Array.from(byId.values());
  }

  const api = {
    round2,
    parseISODate,
    formatISODate,
    addDays,
    addMonths,
    diffDays,
    estimateEndDate,
    calculateLoan,
    generateSchedule,
    summarizeDebt,
    summarizeByDebtor
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.DebtCalc = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
