import { formatDate } from './format.js?v=4';
import { initShell, loadShellData, setOnExpenseSaved } from './shell.js?v=10';

let presets = null;
let activePreset = 'currentCycle';
let currentRange = { start: '', end: '' };

function updateRangeLabel() {
  const label = document.getElementById('report-range-label');
  if (currentRange.start && currentRange.end) {
    label.textContent = `${formatDate(currentRange.start)} to ${formatDate(currentRange.end)}`;
  } else {
    label.textContent = '';
  }
}

const MAX_REPORT_DAYS = 366 * 5;

function diffDays(startIso, endIso) {
  const s = new Date(`${startIso}T00:00:00Z`).getTime();
  const e = new Date(`${endIso}T00:00:00Z`).getTime();
  return Math.floor((e - s) / 86400000) + 1;
}

function validateAndReadRange() {
  const errEl = document.getElementById('custom-range-error');
  errEl.textContent = '';
  if (activePreset === 'custom') {
    const start = document.getElementById('custom-start').value;
    const end = document.getElementById('custom-end').value;
    if (!start || !end) {
      errEl.textContent = 'Select both start and end dates.';
      return null;
    }
    if (start > end) {
      errEl.textContent = 'Start date must not be after end date.';
      return null;
    }
    if (diffDays(start, end) > MAX_REPORT_DAYS) {
      errEl.textContent = 'Report range cannot exceed 5 years.';
      return null;
    }
    currentRange = { start, end };
  } else if (presets && presets[activePreset]) {
    currentRange = { ...presets[activePreset] };
  }
  updateRangeLabel();
  if (currentRange.start && currentRange.end) {
    const qs = new URLSearchParams({
      start: currentRange.start,
      end: currentRange.end,
      theme: window.AppTheme.get(),
    }).toString();
    document.getElementById('btn-download-report').href = `/reports/download?${qs}`;
  }
  return currentRange;
}

function renderReportFrame() {
  const range = validateAndReadRange();
  if (!range) return;
  const theme = window.AppTheme.get();
  const qs = new URLSearchParams({
    start: range.start,
    end: range.end,
    theme,
  }).toString();

  document.getElementById('report-iframe').src = `/reports/render?${qs}`;
  document.getElementById('btn-download-report').href = `/reports/download?${qs}`;
}

async function init() {
  initShell();
  setOnExpenseSaved(() => renderReportFrame());

  const shellData = await loadShellData();
  presets = shellData.presets;

  const customRow = document.getElementById('custom-range-row');
  const startInput = document.getElementById('custom-start');
  const endInput = document.getElementById('custom-end');
  startInput.value = presets.currentCycle.start;
  endInput.value = presets.currentCycle.end;

  for (const btn of document.querySelectorAll('[data-preset]')) {
    btn.addEventListener('click', () => {
      activePreset = btn.dataset.preset;
      for (const b of document.querySelectorAll('[data-preset]')) {
        b.setAttribute('aria-checked', String(b === btn));
      }
      customRow.hidden = activePreset !== 'custom';
      if (activePreset === 'custom') {
        validateAndReadRange();
      } else {
        renderReportFrame();
      }
    });
  }

  startInput.addEventListener('change', validateAndReadRange);
  endInput.addEventListener('change', validateAndReadRange);

  document.getElementById('btn-generate-report').addEventListener('click', () => {
    renderReportFrame();
  });

  document.getElementById('btn-print-report').addEventListener('click', () => {
    const frame = document.getElementById('report-iframe');
    if (frame?.contentWindow) {
      frame.contentWindow.postMessage('print-report', '*');
    }
  });

  window.addEventListener('themechange', () => {
    renderReportFrame();
  });

  renderReportFrame();
}

init();
