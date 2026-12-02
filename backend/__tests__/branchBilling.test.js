require('./setup');
const request = require('supertest');
const app = require('../src/app');
const { signToken, superAdminToken, mockAuthUsers } = require('./helpers');
const { User, Shop, SubscriptionPayment, PaymentRequest, PlatformSetting, sequelize } = require('../src/models');
const { discountedPrice, pickLeader, monthlyRecurring, quoteBranches } = require('../src/utils/branchPricing');

// Plans (defaults): starter 15,000, growth 30,000, business 90,000; 25% off.
const DAY = 86400000;
const paid = (days = 20) => new Date(Date.now() + days * DAY);
const past = (days = 40) => new Date(Date.now() - days * DAY);
const shopRow = (id, extra = {}) => ({ id, name: `Branch ${id}`, organizationId: 7, plan: null, trialEndsAt: past(), paidUntil: null, isActive: true, ...extra });

const OWNER = { id: 50, role: 'Admin', name: 'Owner', username: 'owner', shopId: 10, ownerOrgId: 7, tokenVersion: 0 };
const MANAGER = { id: 60, role: 'Admin', name: 'Manager', username: 'manager', shopId: 10, ownerOrgId: null, tokenVersion: 0 };
const tokenFor = (u) => signToken({ id: u.id, role: u.role, shopId: u.shopId, tv: 0 });

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthUsers();
  const fallback = User.findByPk.getMockImplementation();
  User.findByPk.mockImplementation(async (id, ...rest) => ({ 50: OWNER, 60: MANAGER }[id] || fallback(id, ...rest)));
  PlatformSetting.findByPk.mockResolvedValue(null);
  Shop.findAll.mockReset();
  Shop.findByPk.mockReset();
  SubscriptionPayment.findOne.mockReset();
  SubscriptionPayment.findAll.mockReset();
  SubscriptionPayment.findByPk.mockReset();
  SubscriptionPayment.create.mockReset();
});

describe('branch discount arithmetic', () => {
  it('takes 25% off and rounds down to the nearest 500', () => {
    expect(discountedPrice(30000, 25)).toBe(22500);
    expect(discountedPrice(15000, 25)).toBe(11000); // 11,250 -> 11,000
    expect(discountedPrice(90000, 25)).toBe(67500);
    expect(discountedPrice(30000, 0)).toBe(30000);
  });

  it('gives full price to the most expensive plan, and to the oldest on a tie', () => {
    expect(pickLeader([{ shopId: 3, price: 30000 }, { shopId: 2, price: 90000 }]).shopId).toBe(2);
    expect(pickLeader([{ shopId: 9, price: 30000 }, { shopId: 4, price: 30000 }]).shopId).toBe(4);
  });

  it('counts monthly takings with the discount inside each business', () => {
    const total = monthlyRecurring([
      { id: 1, organizationId: null, price: 30000 },
      { id: 2, organizationId: 7, price: 30000 },
      { id: 3, organizationId: 7, price: 30000 },
      { id: 4, organizationId: 7, price: 15000 },
    ], 25);
    expect(total).toBe(30000 + 30000 + 22500 + 11000);
  });
});

describe('quoteBranches', () => {
  it('a single shop pays the plan price', async () => {
    const q = await quoteBranches({ items: [{ shop: shopRow(1, { organizationId: null }), planKey: 'growth' }], months: 3 });
    expect(q.lines[0]).toMatchObject({ monthly: 30000, discounted: false, amount: 90000 });
    expect(Shop.findAll).not.toHaveBeenCalled();
  });

  it('paying for two branches together: one full, one discounted', async () => {
    Shop.findAll.mockResolvedValue([]);
    const q = await quoteBranches({ items: [{ shop: shopRow(10), planKey: 'growth' }, { shop: shopRow(20), planKey: 'growth' }], months: 1 });
    expect(q.lines.map((l) => [l.shopId, l.monthly, l.discounted])).toEqual([[10, 30000, false], [20, 22500, true]]);
    expect(q.total).toBe(52500);
  });

  it('a branch is discounted when another branch on a dearer plan is already paid up', async () => {
    Shop.findAll.mockResolvedValue([shopRow(10, { plan: 'business', paidUntil: paid() })]);
    const q = await quoteBranches({ items: [{ shop: shopRow(20), planKey: 'growth' }], months: 1 });
    expect(q.lines[0]).toMatchObject({ monthly: 22500, discounted: true });
    expect(q.leader).toMatchObject({ shopId: 10, inBatch: false });
  });

  it('an unpaid branch on an expensive plan earns nobody a discount', async () => {
    // Branch 99 sits on Business but never paid (trial over, nothing paid).
    Shop.findAll.mockResolvedValue([shopRow(99, { plan: 'business', trialEndsAt: past(), paidUntil: past(5) })]);
    const q = await quoteBranches({ items: [{ shop: shopRow(10), planKey: 'growth' }], months: 1 });
    expect(q.lines[0]).toMatchObject({ monthly: 30000, discounted: false });
  });

  it('a branch still on trial does not count either', async () => {
    Shop.findAll.mockResolvedValue([shopRow(99, { plan: 'business', trialEndsAt: paid(10) })]);
    const q = await quoteBranches({ items: [{ shop: shopRow(10), planKey: 'growth' }], months: 1 });
    expect(q.lines[0].discounted).toBe(false);
  });

  it('refuses shops from different businesses in one quote', async () => {
    await expect(quoteBranches({ items: [{ shop: shopRow(10), planKey: 'growth' }, { shop: shopRow(20, { organizationId: 8 }), planKey: 'growth' }] }))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe('POST /api/billing/payments for several branches', () => {
  const body = {
    method: 'MTN Mobile Money', reference: 'MP123456789', months: 2,
    branches: [{ shopId: 10, plan: 'growth' }, { shopId: 20, plan: 'starter' }],
  };

  it('creates one pending payment per branch with server-worked amounts and a shared batch', async () => {
    Shop.findAll
      .mockResolvedValueOnce([shopRow(10), shopRow(20)]) // the branches asked for
      .mockResolvedValueOnce([]); // no other paying branches
    SubscriptionPayment.findOne.mockResolvedValue(null);
    SubscriptionPayment.create.mockImplementation(async (v) => ({ id: Math.floor(Math.random() * 1000), ...v }));
    sequelize.transaction.mockImplementationOnce(async (fn) => fn({}));

    const res = await request(app).post('/api/billing/payments').set('Authorization', `Bearer ${tokenFor(OWNER)}`)
      .send({ ...body, amount: 1 });

    expect(res.status).toBe(201);
    const rows = SubscriptionPayment.create.mock.calls.map(([v]) => v);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ shopId: 10, plan: 'growth', months: 2, amount: 60000, status: 'pending', reference: 'MP123456789' });
    expect(rows[1]).toMatchObject({ shopId: 20, plan: 'starter', months: 2, amount: 22000 }); // 11,000 x 2
    expect(rows[0].batchId).toBeTruthy();
    expect(rows[1].batchId).toBe(rows[0].batchId);
    expect(res.body.total).toBe(82000);
  });

  it('is refused for someone who is not the business owner', async () => {
    const res = await request(app).post('/api/billing/payments').set('Authorization', `Bearer ${tokenFor(MANAGER)}`).send(body);
    expect(res.status).toBe(403);
    expect(SubscriptionPayment.create).not.toHaveBeenCalled();
  });

  it('refuses a shop outside the owner’s business', async () => {
    Shop.findAll.mockResolvedValueOnce([shopRow(10), shopRow(20, { organizationId: 8 })]);
    const res = await request(app).post('/api/billing/payments').set('Authorization', `Bearer ${tokenFor(OWNER)}`).send(body);
    expect(res.status).toBe(403);
    expect(SubscriptionPayment.create).not.toHaveBeenCalled();
  });

  it('refuses the same branch twice', async () => {
    const res = await request(app).post('/api/billing/payments').set('Authorization', `Bearer ${tokenFor(OWNER)}`)
      .send({ ...body, branches: [{ shopId: 10, plan: 'growth' }, { shopId: 10, plan: 'growth' }] });
    expect(res.status).toBe(400);
  });

  it('a single-plan payment uses the branch price too', async () => {
    Shop.findByPk.mockResolvedValue(shopRow(10));
    Shop.findAll.mockResolvedValueOnce([shopRow(20, { plan: 'business', paidUntil: paid() })]);
    SubscriptionPayment.findOne.mockResolvedValue(null);
    SubscriptionPayment.create.mockImplementation(async (v) => ({ id: 1, ...v }));
    sequelize.transaction.mockImplementationOnce(async (fn) => fn({}));
    const res = await request(app).post('/api/billing/payments').set('Authorization', `Bearer ${tokenFor(OWNER)}`)
      .send({ method: 'Airtel Money', reference: 'AT99887766', plan: 'growth', months: 1 });
    expect(res.status).toBe(201);
    expect(SubscriptionPayment.create.mock.calls[0][0]).toMatchObject({ shopId: 10, amount: 22500, batchId: null });
  });
});

describe('confirming a payment that covered several branches', () => {
  it('confirms every branch in the batch together', async () => {
    const t = { commit: jest.fn(), rollback: jest.fn(), finished: false, LOCK: { UPDATE: 'UPDATE' } };
    sequelize.transaction.mockResolvedValueOnce(t);
    const mk = (id, shopId) => ({ id, shopId, plan: 'growth', months: 1, amount: '30000', status: 'pending', method: 'MTN Mobile Money', reference: 'MP1', batchId: 'b-1', save: jest.fn() });
    const first = mk(1, 10);
    const second = mk(2, 20);
    SubscriptionPayment.findByPk.mockResolvedValue(first);
    SubscriptionPayment.findAll.mockResolvedValue([first, second]);
    Shop.findByPk.mockImplementation(async (id) => ({ ...shopRow(id), save: jest.fn() }));
    PaymentRequest.update.mockResolvedValue([0]);

    const res = await request(app).post('/api/admin/payments/1/confirm').set('Authorization', `Bearer ${superAdminToken()}`).send({});

    expect(res.status).toBe(200);
    expect(SubscriptionPayment.findAll.mock.calls[0][0].where).toEqual({ batchId: 'b-1', status: 'pending' });
    expect(first.status).toBe('confirmed');
    expect(second.status).toBe('confirmed');
    expect(res.body.payments).toHaveLength(2);
    expect(t.commit).toHaveBeenCalled();
  });

  it('rejects every branch in the batch together', async () => {
    const mk = (id) => ({ id, shopId: id * 10, amount: '30000', status: 'pending', method: 'MTN Mobile Money', batchId: 'b-2', save: jest.fn() });
    const a = mk(1);
    const b = mk(2);
    SubscriptionPayment.findByPk.mockResolvedValue(a);
    SubscriptionPayment.findAll.mockResolvedValue([a, b]);
    const res = await request(app).post('/api/admin/payments/1/reject').set('Authorization', `Bearer ${superAdminToken()}`).send({ note: 'Not on statement' });
    expect(res.status).toBe(200);
    expect([a.status, b.status]).toEqual(['rejected', 'rejected']);
    expect(b.note).toBe('Not on statement');
  });
});
