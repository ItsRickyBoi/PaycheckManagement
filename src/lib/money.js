const numFmt = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
});

function formatRupiah(amount) {
  const n = Math.round(Number(amount) || 0);
  return n < 0 ? `-Rp ${numFmt.format(Math.abs(n))}` : `Rp ${numFmt.format(n)}`;
}

module.exports = { formatRupiah };
