// Sale lines where the shop got less than the item cost it.
//
// The price that counts is what the customer really paid for the item: the
// line price, less its share of any discount on the whole sale (spread over
// the lines by value). Units returned on the same sale are left out. Cost is
// the cost recorded when the item was sold, else the product's cost price;
// with no cost known a line cannot be judged and is skipped.
//
// Each line gets the reason, so the owner knows what to fix:
//   price_cut     the price was lowered at the till
//   listed_price  sold at its normal price, which is below cost (a
//                 retail, wholesale or customer price that needs raising)
//   sale_discount the item price was fine; a discount on the whole sale
//                 took it below cost

const round = (n) => Math.round(n * 100) / 100;

// rows: [{ saleId, receiptNumber, createdAt, productId, productName, category,
//          quantity, returned, price, listPrice, cost, saleSubtotal,
//          saleDiscount, cashierName, customerName, priceTier }]
function findBelowCost(rows) {
  const lines = [];
  for (const r of rows) {
    const qty = (Number(r.quantity) || 0) - (Number(r.returned) || 0);
    const cost = Number(r.cost) || 0;
    if (qty <= 0 || cost <= 0) continue;
    const price = Number(r.price) || 0;
    const listPrice = r.listPrice == null ? price : Number(r.listPrice);
    const subtotal = Number(r.saleSubtotal) || 0;
    const discount = Math.max(0, Number(r.saleDiscount) || 0);
    const share = subtotal > 0 ? Math.max(0, subtotal - discount) / subtotal : 1;
    const paid = price * share;
    if (paid >= cost - 0.005) continue;

    let reason = 'sale_discount';
    if (price < listPrice - 0.005 && price < cost - 0.005) reason = 'price_cut';
    else if (price < cost - 0.005) reason = 'listed_price';

    lines.push({
      saleId: r.saleId,
      receiptNumber: r.receiptNumber || null,
      soldAt: r.createdAt,
      productId: r.productId,
      productName: r.productName,
      category: r.category || null,
      quantity: qty,
      paid: round(paid),
      cost: round(cost),
      lossPerUnit: round(cost - paid),
      loss: round((cost - paid) * qty),
      reason,
      priceTier: r.priceTier || 'retail',
      cashier: r.cashierName || null,
      customer: r.customerName || null,
    });
  }
  return lines.sort((a, b) => b.loss - a.loss || new Date(b.soldAt) - new Date(a.soldAt));
}

function summariseBelowCost(lines) {
  const byReason = { price_cut: 0, listed_price: 0, sale_discount: 0 };
  const byProduct = new Map();
  for (const l of lines) {
    byReason[l.reason] += l.loss;
    const p = byProduct.get(l.productId) || { productId: l.productId, name: l.productName, units: 0, loss: 0, lines: 0 };
    p.units += l.quantity;
    p.loss += l.loss;
    p.lines += 1;
    byProduct.set(l.productId, p);
  }
  return {
    lines: lines.length,
    loss: round(lines.reduce((s, l) => s + l.loss, 0)),
    products: byProduct.size,
    sales: new Set(lines.map((l) => l.saleId)).size,
    byReason: Object.fromEntries(Object.entries(byReason).map(([k, v]) => [k, round(v)])),
    topProducts: [...byProduct.values()].map((p) => ({ ...p, loss: round(p.loss) })).sort((a, b) => b.loss - a.loss).slice(0, 5),
  };
}

module.exports = { findBelowCost, summariseBelowCost };
