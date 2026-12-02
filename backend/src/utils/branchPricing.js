// What a branch pays. Every branch has its own plan. In a business with
// several branches, the branch on the most expensive plan pays full price and
// every other branch gets the branch discount (config.branchDiscountPercent,
// 25% by default), rounded down to the nearest 500.
//
// Only branches that are paying count: those being paid for now and those
// already paid up. A branch on trial or unpaid never earns the others a
// discount, so opening an extra branch on an expensive plan and not paying
// for it does not make the real shop cheaper. When two branches are on
// equally priced plans, the older one (lower id) pays full price.

const { Op } = require('sequelize');

const ROUND_TO = 500;
const DEFAULT_DISCOUNT = 25;

function getModels() {
  return require('../models');
}

function discountPercentOf(config) {
  const value = Number(config?.branchDiscountPercent);
  return Number.isFinite(value) ? Math.min(90, Math.max(0, Math.round(value))) : DEFAULT_DISCOUNT;
}

// Monthly price after the branch discount.
function discountedPrice(price, percent) {
  if (!percent) return price;
  return Math.max(0, Math.floor((price * (100 - percent)) / 100 / ROUND_TO) * ROUND_TO);
}

// The paying branch that pays full price: highest plan price, then oldest.
function pickLeader(candidates) {
  return candidates.reduce((best, c) => {
    if (!best) return c;
    if (c.price > best.price) return c;
    if (c.price === best.price && c.shopId < best.shopId) return c;
    return best;
  }, null);
}

// Monthly takings from paying shops, with the branch discount applied inside
// each business. `shops` are { id, organizationId, price } for active shops.
function monthlyRecurring(shops, percent) {
  let total = 0;
  const byOrg = new Map();
  for (const shop of shops) {
    if (!shop.organizationId) total += shop.price;
    else byOrg.set(shop.organizationId, [...(byOrg.get(shop.organizationId) || []), shop]);
  }
  for (const group of byOrg.values()) {
    const leader = pickLeader(group.map((s) => ({ shopId: s.id, price: s.price })));
    for (const s of group) total += s.id === leader.shopId ? s.price : discountedPrice(s.price, percent);
  }
  return total;
}

// Prices for paying for one or more branches of the same business together.
// items: [{ shop, planKey }] (shop needs id, name, organizationId).
// Returns { months, discountPercent, lines, total, leader }.
async function quoteBranches({ items, months, config, transaction }) {
  const { getBillingConfig, findPlan, computeStatus } = require('./subscription');
  const cfg = config || (await getBillingConfig());
  const percent = discountPercentOf(cfg);
  const term = Math.min(24, Math.max(1, Number.parseInt(months, 10) || 1));
  if (!items?.length) throw Object.assign(new Error('Choose at least one branch.'), { status: 400 });

  const resolved = items.map(({ shop, planKey }) => {
    const plan = findPlan(cfg, planKey);
    if (!plan) throw Object.assign(new Error(`Choose a plan for ${shop.name}.`), { status: 400 });
    return { shop, plan };
  });
  const organizationId = resolved[0].shop.organizationId || null;
  if (resolved.some((r) => (r.shop.organizationId || null) !== organizationId)) {
    throw Object.assign(new Error('These shops are not branches of the same business.'), { status: 400 });
  }

  let leader = null;
  if (organizationId && percent > 0) {
    const { Shop } = getModels();
    const ids = resolved.map((r) => r.shop.id);
    const others = await Shop.findAll({
      where: { organizationId, id: { [Op.notIn]: ids } },
      attributes: ['id', 'name', 'plan', 'trialEndsAt', 'paidUntil', 'isActive'],
      transaction,
    });
    const paying = (others || [])
      .filter((s) => s.isActive !== false && computeStatus(s, cfg).state === 'active' && findPlan(cfg, s.plan))
      .map((s) => ({ shopId: s.id, name: s.name, price: findPlan(cfg, s.plan).price, inBatch: false }));
    leader = pickLeader([...paying, ...resolved.map((r) => ({ shopId: r.shop.id, name: r.shop.name, price: r.plan.price, inBatch: true }))]);
  }

  const lines = resolved.map(({ shop, plan }) => {
    const discounted = Boolean(leader) && leader.shopId !== shop.id;
    const monthly = discounted ? discountedPrice(plan.price, percent) : plan.price;
    return {
      shopId: shop.id,
      shopName: shop.name,
      plan: plan.key,
      planName: plan.name,
      fullMonthly: plan.price,
      monthly,
      discounted: discounted && monthly < plan.price,
      amount: monthly * term,
    };
  });

  return {
    months: term,
    discountPercent: percent,
    lines,
    total: lines.reduce((sum, l) => sum + l.amount, 0),
    leader: leader ? { shopId: leader.shopId, name: leader.name, inBatch: leader.inBatch } : null,
  };
}

// One branch on one plan: the common case on the Billing page.
async function quoteShop({ shop, planKey, months, config, transaction }) {
  const quote = await quoteBranches({ items: [{ shop, planKey }], months, config, transaction });
  return { ...quote.lines[0], months: quote.months, discountPercent: quote.discountPercent };
}

module.exports = { ROUND_TO, DEFAULT_DISCOUNT, discountPercentOf, discountedPrice, pickLeader, monthlyRecurring, quoteBranches, quoteShop };
