const assert = require('node:assert/strict');
const test = require('node:test');

const invoice = require('../lib/invoice');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billedOrder(items, coupon = '') {
  const { subtotal, discount, tax, total } = pricing.computeTotals(items, coupon);
  // Mirror the order fields saved by checkout without invoking the JSON store.
  return {
    id: 1001,
    date: '15/11/2026',
    customer: 'Walk-in',
    paymentMode: 'cash',
    status: 'completed',
    items,
    coupon,
    subtotal,
    discount,
    tax,
    total,
  };
}

test('printed invoice matches the amount billed and GST for a mixed-rate order with a capped coupon', () => {
  const order = billedOrder([
    { id: 1, name: 'Rice', hsn: '1006', price: 1000, qty: 1 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 1000, qty: 1 },
  ], 'SAVE10');
  const html = invoice.render(order);
  const printedTotal = html.match(/Invoice Total<\/td><td class="r">₹([\d.]+)/)?.[1];
  const printedTax = html.match(/Total GST\)<\/td><td class="r">₹([\d.]+)/)?.[1];

  assert.deepEqual({ total: printedTotal, gst: printedTax }, { total: '2007.25', gst: '157.25' });
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('invoice and checkout agree for a default-rate order without a coupon', () => {
  const order = billedOrder([{ id: 1, name: 'Sample item', price: 100, qty: 2 }]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 236);
  assert.equal(figures.total, 236);
  assert.equal(figures.tax, 36);
  assert.equal(figures.cgst, 18);
  assert.equal(figures.sgst, 18);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
  assert.equal(reports.getGstReconciliation({ orders: [order] }).rows[0].matched, true);
});

test('historical reprints show saved billed figures when pricing rules have changed', () => {
  const order = {
    id: 850,
    items: [{ id: 1, name: 'Rice', hsn: '1006', price: 1000, qty: 1 }],
    coupon: 'SAVE10',
    subtotal: 1000,
    discount: 125,
    tax: 43.75,
    total: 918.75,
  };
  const html = invoice.render(order);

  assert.match(html, /Invoice Total<\/td><td class="r">₹918\.75/);
  assert.match(html, /Total GST\)<\/td><td class="r">₹43\.75/);
  assert.match(html, /-₹125\.00/);
  assert.doesNotMatch(html, /class="r">5%<\/td>/);
  assert.match(html, /Billed line GST could not be reconstructed/);
  assert.equal(reports.getGstReconciliation({ orders: [order] }).rows[0].matched, false);
});

test('invoice uses the billed HSN rates of 5% and 12%', () => {
  const items = [
    { id: 1, name: 'Rice', hsn: '1006', price: 100, qty: 1 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 100, qty: 1 },
  ];
  const billed = pricing.computeTotals(items, '');
  const order = billedOrder(items);
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(billed.lines.map(line => [line.gstPercent, line.tax]), [[5, 5], [12, 12]]);
  assert.deepEqual([billed.tax, billed.cgst, billed.sgst, billed.total], [17, 8.5, 8.5, 217]);
  assert.deepEqual(figures.rows.map(row => [row.hsn, row.gstPercent, row.lineTax]), [
    ['1006', 5, 5],
    ['0405', 12, 12],
  ]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [17, 8.5, 8.5, 217]);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice uses the billed coupon cap and calculates GST after discount', () => {
  const items = [
    { id: 1, name: 'Rice', hsn: '1006', price: 1000, qty: 1 },
    { id: 2, name: 'Ghee', hsn: '0405', price: 1000, qty: 1 },
  ];
  const order = billedOrder(items, 'SAVE10');
  const billed = pricing.computeTotals(items, order.coupon);
  const figures = invoice.computeInvoiceFigures(order);
  const report = reports.getGstReconciliation({ orders: [order] });

  assert.deepEqual(billed.lines.map(line => [line.discount, line.taxable, line.tax]), [
    [75, 925, 46.25],
    [75, 925, 111],
  ]);
  assert.deepEqual([billed.discount, billed.tax, billed.cgst, billed.sgst, billed.total], [
    150, 157.25, 78.63, 78.62, 2007.25,
  ]);
  assert.deepEqual([figures.discount, figures.tax, figures.cgst, figures.sgst, figures.total], [
    150, 157.25, 78.63, 78.62, 2007.25,
  ]);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [46.25, 111]);
  assert.equal(report.mismatchCount, 0);
  assert.equal(report.totalDelta, 0);
  assert.equal(report.rows[0].delta, 0);
  assert.equal(report.rows[0].matched, true);
});

test('invoice and reconciliation agree with billed GST on an uncapped percentage discount', () => {
  const order = billedOrder([{ id: 1, name: 'Tea', hsn: '0902', price: 1000, qty: 1 }], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);
  const report = reports.getGstReconciliation({ orders: [order] });

  assert.deepEqual([order.discount, order.tax, order.total], [100, 162, 1062]);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [100, 162, 1062]);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
  assert.equal(report.mismatchCount, 0);
  assert.equal(report.totalDelta, 0);
  assert.equal(report.rows[0].matched, true);
});

test('invoice aggregates the same rounded line GST as checkout', () => {
  const items = [
    { id: 1, name: 'Sample A', price: 0.03, qty: 1 },
    { id: 2, name: 'Sample B', price: 0.03, qty: 1 },
  ];
  const order = billedOrder(items);
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual([order.tax, order.total], [0.02, 0.08]);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [0.01, 0.01]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [0.02, 0.01, 0.01, 0.08]);
});
