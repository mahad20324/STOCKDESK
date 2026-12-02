require('./setup');
const request = require('supertest');
const app = require('../src/app');
const { adminToken, staffToken, mockAuthUsers } = require('./helpers');
// The report queries through the shared connection, so stub that.
const db = require('../src/config/db');
const { buildRunway, summarise } = require('../src/utils/stockRunway');

const NOW = new Date('2026-12-02T12:00:00Z');
const OLD = '2026-01-01T00:00:00Z';
const row = (extra) => ({ id: 1, name: 'Sugar', category: 'Food', quantity: 30, buyPrice: '4000', createdAt: OLD, sold: 60, returned: 0, ...extra });

describe('buildRunway', () => {
  it('days left = stock / units sold per day over the window', () => {
    const [sugar] = buildRunway([row()], { days: 30, now: NOW });
    expect(sugar.perDay).toBe(2); // 60 in 30 days
    expect(sugar.daysLeft).toBe(15); // 30 in stock
    expect(sugar.runsOutOn.slice(0, 10)).toBe('2026-12-17');
    expect(sugar.reorder).toBe(30); // 2 x 30 days = 60, have 30
    expect(sugar.reorderCost).toBe(120000);
  });

  it('takes returns off what was sold, and leaves out products that did not sell', () => {
    const items = buildRunway([row({ sold: 10, returned: 4 }), row({ id: 2, name: 'Salt', sold: 3, returned: 3 })], { days: 30, now: NOW });
    expect(items.map((i) => i.name)).toEqual(['Sugar']);
    expect(items[0].soldInWindow).toBe(6);
  });

  it('measures a newly added product from the day it was added, but over at least a week', () => {
    const tenDaysOld = new Date(NOW.getTime() - 10 * 86400000).toISOString();
    const yesterday = new Date(NOW.getTime() - 1 * 86400000).toISOString();
    const [a] = buildRunway([row({ createdAt: tenDaysOld, sold: 20, quantity: 10 })], { days: 30, now: NOW });
    expect(a.perDay).toBe(2); // 20 in 10 days, not 20 in 30
    expect(a.daysLeft).toBe(5);
    const [b] = buildRunway([row({ createdAt: yesterday, sold: 7, quantity: 10 })], { days: 30, now: NOW });
    expect(b.perDay).toBe(1); // 7 over the 7-day minimum
  });

  it('puts products already out of stock first, then the soonest to run out', () => {
    const items = buildRunway([
      row({ id: 1, name: 'Slow', quantity: 100, sold: 30 }),
      row({ id: 2, name: 'Gone', quantity: 0, sold: 30 }),
      row({ id: 3, name: 'Soon', quantity: 3, sold: 30 }),
    ], { days: 30, now: NOW });
    expect(items.map((i) => [i.name, i.daysLeft])).toEqual([['Gone', 0], ['Soon', 3], ['Slow', 100]]);
    expect(items[0].runsOutOn).toBeNull();
    expect(summarise(items)).toMatchObject({ out: 1, within7: 2, within14: 2 });
  });
});

describe('GET /api/reports/stock-runway', () => {
  beforeAll(() => mockAuthUsers());
  let query;
  beforeEach(() => { query = jest.spyOn(db, 'query').mockResolvedValue([]); });
  afterEach(() => query.mockRestore());

  it('is for admins', async () => {
    const res = await request(app).get('/api/reports/stock-runway').set('Authorization', `Bearer ${staffToken()}`);
    expect(res.status).toBe(403);
  });

  it('refuses a window outside 7 to 90 days', async () => {
    const res = await request(app).get('/api/reports/stock-runway?days=365').set('Authorization', `Bearer ${adminToken()}`);
    expect(res.status).toBe(400);
  });

  it('returns the products with the summary, for this shop only', async () => {
    query.mockResolvedValueOnce([row({ quantity: 4, sold: 30 })]);
    const res = await request(app).get('/api/reports/stock-runway?days=30').set('Authorization', `Bearer ${adminToken()}`);
    expect(res.status).toBe(200);
    expect(query.mock.calls[0][1].replacements.shopId).toBe(10);
    expect(res.body).toMatchObject({ days: 30, coverDays: 30, count: 1, within7: 1, out: 0 });
    expect(res.body.items[0]).toMatchObject({ name: 'Sugar', perDay: 1, daysLeft: 4, reorder: 26 });
  });
});
