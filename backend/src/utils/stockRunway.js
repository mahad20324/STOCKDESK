// How long each product's stock will last at the speed it has been selling.
//
// Speed = units sold (minus units returned) over the last `days` days,
// divided by the days the product could have sold in that window: the whole
// window, or the days since it was added if that is shorter (at least
// MIN_DAYS, so one sale on a product added yesterday does not look like a
// flood). Days left = stock on hand / units per day.

const DAY = 86400000;
const MIN_DAYS = 7;
const COVER_DAYS = 30; // suggested order: enough to last this long

// rows: [{ id, name, category, quantity, buyPrice, sellPrice, createdAt, sold, returned }]
// Returns only products that have been selling, soonest to run out first.
function buildRunway(rows, { days, now = new Date(), coverDays = COVER_DAYS } = {}) {
  const items = [];
  for (const row of rows) {
    const units = (Number(row.sold) || 0) - (Number(row.returned) || 0);
    if (units <= 0) continue;
    const ageDays = row.createdAt ? Math.max(0, (now - new Date(row.createdAt)) / DAY) : days;
    const window = Math.min(days, Math.max(MIN_DAYS, ageDays));
    const perDay = units / window;
    const quantity = Math.max(0, Number(row.quantity) || 0);
    const daysLeft = Math.floor(quantity / perDay);
    const runsOutOn = new Date(now.getTime() + daysLeft * DAY);
    const reorder = Math.max(0, Math.ceil(perDay * coverDays) - quantity);
    items.push({
      id: row.id,
      name: row.name,
      category: row.category || null,
      quantity,
      soldInWindow: units,
      perDay: Math.round(perDay * 10) / 10,
      daysLeft,
      runsOutOn: quantity > 0 ? runsOutOn.toISOString() : null,
      reorder,
      reorderCost: reorder * (Number(row.buyPrice) || 0),
    });
  }
  return items.sort((a, b) => a.daysLeft - b.daysLeft || b.perDay - a.perDay || a.name.localeCompare(b.name));
}

function summarise(items) {
  const soon = items.filter((i) => i.daysLeft <= 14);
  return {
    out: items.filter((i) => i.quantity <= 0).length,
    within7: items.filter((i) => i.daysLeft <= 7).length,
    within14: soon.length,
    // What it costs to stock up everything running out in two weeks so it
    // lasts COVER_DAYS.
    reorderCost: soon.reduce((s, i) => s + i.reorderCost, 0),
    reorderUnits: soon.reduce((s, i) => s + i.reorder, 0),
  };
}

module.exports = { buildRunway, summarise, MIN_DAYS, COVER_DAYS };
