// Stock of the same product across the branches of a business. A product is
// "the same" in two branches when its SKU matches or, failing that, its name
// does (the rule stock transfers use). Products linked through either are
// grouped together, so "Sugar 1kg" with SKU SUG1 in one branch and "Sugar 1kg"
// without a SKU in another still land on one row.

const norm = (v) => String(v || '').trim().toLowerCase();

// products: [{ id, shopId, name, sku, category, quantity, sellPrice, lowStock }]
// shops: [{ id, name }] in display order.
// Returns rows: { name, sku, category, total, branches: [{ shopId, productId,
// quantity, sellPrice, level }] } with one entry per shop (null where the
// branch does not stock it), sorted by name.
function groupAcrossBranches(products, shops) {
  const parent = new Map();
  const find = (k) => {
    let root = k;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = k;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const add = (k) => { if (!parent.has(k)) parent.set(k, k); };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  for (const p of products) {
    const nameKey = `n:${norm(p.name)}`;
    add(nameKey);
    if (norm(p.sku)) {
      const skuKey = `s:${norm(p.sku)}`;
      add(skuKey);
      union(skuKey, nameKey);
    }
  }

  const groups = new Map();
  for (const p of products) {
    const root = find(`n:${norm(p.name)}`);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(p);
  }

  const rows = [];
  for (const members of groups.values()) {
    // Named as the first listed branch (the owner's current one) calls it.
    const order = new Map(shops.map((s, i) => [s.id, i]));
    const first = [...members].sort((a, b) => (order.get(a.shopId) ?? 99) - (order.get(b.shopId) ?? 99))[0];
    const sku = members.find((m) => norm(m.sku))?.sku || null;
    const branches = shops.map((shop) => {
      const own = members.filter((m) => m.shopId === shop.id);
      if (!own.length) return null;
      const quantity = own.reduce((s, m) => s + (Number(m.quantity) || 0), 0);
      const lowStock = Number(own[0].lowStock ?? 5);
      return {
        shopId: shop.id,
        productId: own[0].id,
        quantity,
        sellPrice: Number(own[0].sellPrice) || 0,
        level: quantity <= 0 ? 'out' : quantity <= lowStock ? 'low' : 'ok',
      };
    });
    rows.push({
      name: String(first.name).trim(),
      sku,
      category: first.category || null,
      total: branches.reduce((s, b) => s + (b ? b.quantity : 0), 0),
      branches,
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { groupAcrossBranches };
