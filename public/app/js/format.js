const idNumber = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatRupiah(amount) {
  const n = Math.round(Number(amount) || 0);
  return n < 0 ? `-Rp ${idNumber.format(Math.abs(n))}` : `Rp ${idNumber.format(n)}`;
}

export function formatDigits(raw) {
  const digits = String(raw ?? '').replace(/\D+/g, '');
  if (!digits) return '';
  const num = Number.parseInt(digits, 10);
  if (!Number.isFinite(num) || num <= 0) return '';
  return idNumber.format(num);
}

export function parseRupiahInput(raw) {
  const digits = String(raw ?? '').replace(/\D+/g, '');
  if (!digits) return 0;
  const num = Number.parseInt(digits, 10);
  return Number.isFinite(num) ? num : 0;
}

export function formatDate(isoStr, { includeYear = true } = {}) {
  if (typeof isoStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoStr)) {
    return String(isoStr || '');
  }
  const [y, m, d] = isoStr.split('-').map(Number);
  const mon = MONTHS[m - 1] || '';
  const day = String(d).padStart(2, '0');
  return includeYear ? `${day} ${mon} ${y}` : `${day} ${mon}`;
}

export function createCategoryChip(name, color) {
  const chip = document.createElement('span');
  chip.className = 'chip';
  const dot = document.createElement('span');
  dot.className = 'chip-dot';
  if (/^#[0-9A-Fa-f]{6}$/.test(String(color || ''))) {
    dot.style.backgroundColor = color;
  }
  const label = document.createElement('span');
  label.textContent = name || 'Other';
  chip.append(dot, label);
  return chip;
}

export const unitFmt = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});
export const lotFmt = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 4,
});
export const cryptoQtyFmt = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 8,
});
export const navFmt = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
export const stockPriceFmt = new Intl.NumberFormat('id-ID', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});
const usdFmt = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const usdSmallFmt = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

export function formatUsd(n) {
  const val = Number(n);
  if (!Number.isFinite(val) || val <= 0) return '';
  return `$${val >= 1 ? usdFmt.format(val) : usdSmallFmt.format(val)}`;
}

export function cryptoTicker(fundId) {
  return String(fundId || '').replace(/-USD$/i, '');
}
