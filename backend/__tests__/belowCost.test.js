require('./setup');
const request = require('supertest');
const app = require('../src/app');
const { adminToken, staffToken, mockAuthUsers } = require('./helpers');
// The report queries through the shared connection, so stub that.
const db = require('../src/config/db');
const { findBelowCost, summariseBelowCost } = require('../src/utils/belowCost');

const line = (extra) => ({
  saleId: 1, receiptNumber: 'SD-000001', createdAt: '2026-12-01T10:00:00Z', productId: 7, productName: 'Sugar', category: 'Food',
  quantity: 2, returned: 0, price: '5000', listPrice: '5000', cost: '4000', saleSubtotal: '10000', saleDiscount: '0',
  cashierName: 'Aisha', customerName: null, priceTier: 'retail', ...extra,
});

describe('findBelowCost', () => {
  it('ignores lines sold at or above cost', () => {
    expect(findBelowCost([line(), line({ price: '4000', listPrice: '4000' })])).toEqual([]);
  });

  it('a price lowered at the till below cost', () => {
    const [l] = findBelowCost([line({ price: '3500', saleSubtotal: '7000' })]);
    expect(l).toMatchObject({ reason: 'price_cut', paid: 3500, cost: 4000, lossPerUnit: 500, loss: 1000, quantity: 2 });
  });

  it('a listed (retail, wholesale or special) price that is below cost', () => {
    const [l] = findBelowCost([line({ price: '3800', listPrice: '3800', saleSubtotal: '7600', priceTier: 'wholesale' })]);
    expect(l).toMatchObject({ reason: 'listed_price', loss: 400, priceTier: 'wholesale' });
  });

  it('a discount on the whole sale that takes a fine price below cost, shared by value', () => {
    // Sugar 2 x 5,000 and Rice 1 x 10,000 = 20,000, with 5,000 off: everything at 75%.
    const rows = [
      line({ saleSubtotal: '20000', saleDiscount: '5000' }), // 3,750 paid vs 4,000 cost
      line({ productId: 8, productName: 'Rice', quantity: 1, price: '10000', listPrice: '10000', cost: '6000', saleSubtotal: '20000', saleDiscount: '5000' }), // 7,500 vs 6,000: fine
    ];
    const lines = findBelowCost(rows);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ productName: 'Sugar', reason: 'sale_discount', paid: 3750, loss: 500 });
  });

  it('leaves out units returned, and lines with no known cost', () => {
    expect(findBelowCost([line({ price: '3000', saleSubtotal: '6000', returned: 2 })])).toEqual([]);
    const [l] = findBelowCost([line({ price: '3000', saleSubtotal: '6000', returned: 1 })]);
    expect(l.quantity).toBe(1);
    expect(findBelowCost([line({ price: '3000', cost: '0' })])).toEqual([]);
  });

  it('sums up by reason and product, biggest loss first', () => {
    const lines = findBelowCost([
      line({ saleId: 1, price: '3500', saleSubtotal: '7000' }),
      line({ saleId: 2, productId: 8, productName: 'Salt', quantity: 10, price: '700', listPrice: '700', cost: '800', saleSubtotal: '7000' }),
    ]);
    const s = summariseBelowCost(lines);
    expect(s).toMatchObject({ lines: 2, loss: 2000, products: 2, sales: 2, byReason: { price_cut: 1000, listed_price: 1000, sale_discount: 0 } });
    expect(s.topProducts.map((p) => p.name)).toEqual(['Sugar', 'Salt']);
  });
});

describe('GET /api/reports/below-cost', () => {
  beforeAll(() => mockAuthUsers());
  let query;
  beforeEach(() => { query = jest.spyOn(db, 'query').mockResolvedValue([]); });
  afterEach(() => query.mockRestore());

  it('is for admins', async () => {
    const res = await request(app).get('/api/reports/below-cost').set('Authorization', `Bearer ${staffToken()}`);
    expect(res.status).toBe(403);
  });

  it('refuses a period outside 7 to 365 days', async () => {
    const res = await request(app).get('/api/reports/below-cost?days=3').set('Authorization', `Bearer ${adminToken()}`);
    expect(res.status).toBe(400);
  });

  it('returns the lines and totals for this shop', async () => {
    query.mockResolvedValueOnce([line({ price: '3500', saleSubtotal: '7000' })]);
    const res = await request(app).get('/api/reports/below-cost?days=30').set('Authorization', `Bearer ${adminToken()}`);
    expect(res.status).toBe(200);
    expect(query.mock.calls[0][1].replacements.shopId).toBe(10);
    expect(res.body).toMatchObject({ days: 30, lines: 1, loss: 1000 });
    expect(res.body.items[0]).toMatchObject({ productName: 'Sugar', reason: 'price_cut', cashier: 'Aisha' });
  });
});
