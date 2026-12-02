require('./setup');

jest.mock('../src/utils/businessMetrics', () => ({
  ...jest.requireActual('../src/utils/businessMetrics'),
  getMetricsForRange: jest.fn(),
}));

const bcrypt = require('bcryptjs');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const { signToken, superAdminToken, mockAuthUsers } = require('./helpers');
const { User, Shop, Organization, sequelize } = require('../src/models');
const { syncOwnerLogins, linkShops, unlinkShop } = require('../src/utils/branches');

// The owner of business 7 has one login per branch: user 50 in shop 10 and
// user 51 in shop 20. User 60 is a branch manager (Admin) in shop 10 with no
// owner link.
const OWNER_A = { id: 50, role: 'Admin', name: 'Owner', username: 'owner', shopId: 10, ownerOrgId: 7, isVerified: true, tokenVersion: 0 };
const OWNER_B = { id: 51, role: 'Admin', name: 'Owner', username: 'owner', shopId: 20, ownerOrgId: 7, isVerified: true, tokenVersion: 3 };
const MANAGER = { id: 60, role: 'Admin', name: 'Manager', username: 'manager', shopId: 10, ownerOrgId: null, isVerified: true, tokenVersion: 0 };
const USERS = { 50: OWNER_A, 51: OWNER_B, 60: MANAGER };

const tokenFor = (user) => signToken({ id: user.id, role: user.role, shopId: user.shopId, tv: user.tokenVersion });

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthUsers();
  const fallback = User.findByPk.getMockImplementation();
  User.findByPk.mockImplementation(async (id, ...rest) => USERS[id] || fallback(id, ...rest));
  User.findOne.mockReset();
  Shop.findOne.mockReset();
  Shop.findByPk.mockReset();
  Shop.findAll.mockReset();
});

describe('GET /api/branches', () => {
  it('gives anyone who is not a business owner an empty list', async () => {
    const res = await request(app).get('/api/branches').set('Authorization', `Bearer ${tokenFor(MANAGER)}`);
    expect(res.status).toBe(200);
    expect(res.body.branches).toEqual([]);
    expect(Shop.findAll).not.toHaveBeenCalled();
  });

  it('lists the branches of the owner’s business only', async () => {
    Organization.findByPk.mockResolvedValue({ id: 7, name: 'Mukwano Stores' });
    Shop.findAll.mockResolvedValue([
      { id: 10, name: 'Mukwano Ntinda', isActive: true },
      { id: 20, name: 'Mukwano Wandegeya', isActive: true },
    ]);
    const res = await request(app).get('/api/branches').set('Authorization', `Bearer ${tokenFor(OWNER_A)}`);
    expect(res.status).toBe(200);
    expect(Shop.findAll.mock.calls[0][0].where).toEqual({ organizationId: 7 });
    expect(res.body.organization).toEqual({ id: 7, name: 'Mukwano Stores' });
    expect(res.body.branches.map((b) => [b.id, b.current])).toEqual([[10, true], [20, false]]);
  });
});

describe('POST /api/branches/switch', () => {
  it('refuses anyone who is not a business owner', async () => {
    const res = await request(app)
      .post('/api/branches/switch')
      .set('Authorization', `Bearer ${tokenFor(MANAGER)}`)
      .send({ shopId: 20 });
    expect(res.status).toBe(403);
    expect(Shop.findOne).not.toHaveBeenCalled();
  });

  it('only looks for the branch inside the owner’s own business', async () => {
    Shop.findOne.mockResolvedValue(null);
    const res = await request(app)
      .post('/api/branches/switch')
      .set('Authorization', `Bearer ${tokenFor(OWNER_A)}`)
      .send({ shopId: 99 });
    expect(res.status).toBe(404);
    expect(Shop.findOne.mock.calls[0][0].where).toEqual({ id: 99, organizationId: 7 });
  });

  it('refuses switching to the branch you are already in', async () => {
    const res = await request(app)
      .post('/api/branches/switch')
      .set('Authorization', `Bearer ${tokenFor(OWNER_A)}`)
      .send({ shopId: 10 });
    expect(res.status).toBe(400);
  });

  it('refuses a disabled branch', async () => {
    Shop.findOne.mockResolvedValue({ id: 20, name: 'Mukwano Wandegeya', slug: 'w', isActive: false });
    const res = await request(app)
      .post('/api/branches/switch')
      .set('Authorization', `Bearer ${tokenFor(OWNER_A)}`)
      .send({ shopId: 20 });
    expect(res.status).toBe(403);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  it('signs the owner in to their own login in the other branch', async () => {
    Shop.findOne.mockResolvedValue({ id: 20, name: 'Mukwano Wandegeya', slug: 'w', isActive: true });
    Shop.findByPk.mockImplementation(async (id) => ({ id, name: id === 10 ? 'Mukwano Ntinda' : 'Mukwano Wandegeya', isActive: true }));
    User.findOne.mockResolvedValue(OWNER_B);

    const res = await request(app)
      .post('/api/branches/switch')
      .set('Authorization', `Bearer ${tokenFor(OWNER_A)}`)
      .send({ shopId: 20, userId: 60 });

    expect(res.status).toBe(200);
    // The login is chosen by the server from the owner link, never from the request.
    expect(User.findOne.mock.calls[0][0].where).toEqual({ shopId: 20, ownerOrgId: 7, role: 'Admin' });
    const payload = jwt.decode(res.body.token);
    expect(payload).toMatchObject({ id: 51, shopId: 20, tv: 3 });
    expect(res.body.user).toMatchObject({ id: 51, shopId: 20, isBusinessOwner: true, shop: { id: 20, name: 'Mukwano Wandegeya' } });
  });
});

describe('syncOwnerLogins', () => {
  it('does nothing for someone who is not a business owner', async () => {
    expect(await syncOwnerLogins(MANAGER, { endSessions: true })).toBe(0);
    expect(User.update).not.toHaveBeenCalled();
  });

  it('copies the password and two-step settings to the owner’s other branch logins', async () => {
    User.update.mockResolvedValue([1]);
    await syncOwnerLogins({ ...OWNER_A, password: 'hash', totpSecret: 'enc', totpEnabledAt: new Date(0) });
    const [values, options] = User.update.mock.calls[0];
    expect(values).toMatchObject({ password: 'hash', totpSecret: 'enc', totpPendingSecret: null, totpRecoveryCodes: null });
    expect(values).not.toHaveProperty('tokenVersion');
    expect(options.where.ownerOrgId).toBe(7);
    expect(options.where.id).toBeDefined();
  });

  it('signs the other logins out when asked', async () => {
    User.update.mockResolvedValue([1]);
    await syncOwnerLogins({ ...OWNER_A, password: 'hash' }, { endSessions: true });
    expect(User.update.mock.calls[0][0].tokenVersion).toEqual(sequelize.literal('"tokenVersion" + 1'));
  });
});

describe('a password change by a business owner', () => {
  it('applies to every branch login and signs them out', async () => {
    const hash = await bcrypt.hash('OldPass#2026', 4);
    const owner = { ...OWNER_A, password: hash, save: jest.fn() };
    User.findByPk.mockImplementation(async (id) => (id === 50 ? owner : USERS[id] || null));
    User.update.mockResolvedValue([1]);

    const res = await request(app)
      .post('/api/profile/change-password')
      .set('Authorization', `Bearer ${tokenFor(OWNER_A)}`)
      .send({ currentPassword: 'OldPass#2026', newPassword: 'NewPass#2026!', confirmPassword: 'NewPass#2026!' });

    expect(res.status).toBe(200);
    const [values, options] = User.update.mock.calls.find(([, o]) => o?.where?.ownerOrgId === 7);
    expect(values.password).toBe(owner.password);
    expect(values.password).not.toBe(hash);
    expect(values.tokenVersion).toEqual(sequelize.literal('"tokenVersion" + 1'));
    expect(options.where.ownerOrgId).toBe(7);
  });
});

describe('signing in to a branch with the owner’s login from another branch', () => {
  it('finds the owner’s login in the branch that was typed', async () => {
    const hash = await bcrypt.hash('Shared#Pass1', 4);
    Shop.findOne.mockResolvedValue({ id: 20, name: 'Mukwano Wandegeya', slug: 'w', organizationId: 7 });
    User.findOne
      .mockResolvedValueOnce(null) // no "owner@x.com" username in branch 20
      .mockResolvedValueOnce(null) // no such email in branch 20 either
      .mockResolvedValueOnce({ id: 50 }) // it is the owner's email in another branch
      .mockResolvedValueOnce({ ...OWNER_B, password: hash, update: jest.fn() });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ shopName: 'Mukwano Wandegeya', username: 'owner@x.com', password: 'Shared#Pass1' });

    expect(res.status).toBe(200);
    expect(User.findOne.mock.calls[2][0].where.ownerOrgId).toBe(7);
    expect(User.findOne.mock.calls[3][0].where).toEqual({ shopId: 20, ownerOrgId: 7 });
    expect(jwt.decode(res.body.token)).toMatchObject({ id: 51, shopId: 20 });
  });
});

describe('linkShops', () => {
  const shop = (id, organizationId = null) => ({ id, name: `Shop ${id}`, organizationId, update: jest.fn(async function (v) { Object.assign(this, v); }) });
  const owner = (id, shopId, extra = {}) => ({ id, shopId, role: 'Admin', tokenVersion: 2, ownerOrgId: null, ...extra, update: jest.fn() });

  it('refuses two shops that are in different businesses', async () => {
    Shop.findByPk.mockImplementation(async (id) => (id === 10 ? shop(10, 1) : shop(20, 2)));
    await expect(linkShops({ shopId: 10, otherShopId: 20 })).rejects.toMatchObject({ status: 409 });
    expect(Organization.create).not.toHaveBeenCalled();
  });

  it('refuses linking a shop to itself', async () => {
    await expect(linkShops({ shopId: 10, otherShopId: 10 })).rejects.toMatchObject({ status: 400 });
  });

  it('creates the business and gives the joining owner the lead owner’s password', async () => {
    const a = shop(10);
    const b = shop(20);
    const ownerA = owner(50, 10, { password: 'hash-a', totpSecret: 'enc-a' });
    const ownerB = owner(51, 20, { password: 'hash-b' });
    Shop.findByPk.mockImplementation(async (id) => (id === 10 ? a : b));
    User.findOne.mockImplementation(async ({ where }) => (where.shopId === 10 ? ownerA : ownerB));
    Organization.create.mockResolvedValue({ id: 7, name: 'Mukwano Stores' });

    const result = await linkShops({ shopId: 10, otherShopId: 20, name: 'Mukwano Stores' });

    expect(result.organization.id).toBe(7);
    expect(a.update).toHaveBeenCalledWith({ organizationId: 7 }, expect.anything());
    expect(b.update).toHaveBeenCalledWith({ organizationId: 7 }, expect.anything());
    expect(ownerA.update).toHaveBeenCalledWith({ ownerOrgId: 7 }, expect.anything());
    expect(ownerB.update.mock.calls[0][0]).toMatchObject({ password: 'hash-a', totpSecret: 'enc-a', ownerOrgId: 7, tokenVersion: 3 });
  });

  it('adds a shop to the business its partner is already in', async () => {
    const a = shop(10);
    const b = shop(20, 7);
    const ownerA = owner(50, 10, { password: 'hash-a' });
    const ownerB = owner(51, 20, { password: 'hash-group', ownerOrgId: 7 });
    Shop.findByPk.mockImplementation(async (id) => (id === 10 ? a : b));
    User.findOne.mockImplementation(async ({ where }) => (where.shopId === 10 ? ownerA : ownerB));
    Organization.findByPk.mockResolvedValue({ id: 7, name: 'Mukwano Stores' });

    const result = await linkShops({ shopId: 10, otherShopId: 20 });

    expect(Organization.create).not.toHaveBeenCalled();
    expect(result.joining.id).toBe(10);
    expect(ownerA.update.mock.calls[0][0]).toMatchObject({ password: 'hash-group', ownerOrgId: 7 });
    expect(ownerB.update).not.toHaveBeenCalled();
  });
});

describe('unlinkShop', () => {
  it('removes the owner link and the empty business', async () => {
    const s = { id: 20, name: 'Shop 20', organizationId: 7, update: jest.fn() };
    Shop.findByPk.mockResolvedValue(s);
    Shop.count.mockResolvedValue(0);
    const result = await unlinkShop({ shopId: 20 });
    expect(User.update).toHaveBeenCalledWith({ ownerOrgId: null }, expect.objectContaining({ where: { shopId: 20, ownerOrgId: 7 } }));
    expect(s.update).toHaveBeenCalledWith({ organizationId: null }, expect.anything());
    expect(Organization.destroy).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7 } }));
    expect(result.remaining).toBe(0);
  });
});

describe('admin branch routes', () => {
  it('are for the platform owner only', async () => {
    const res = await request(app)
      .post('/api/admin/shops/10/branches')
      .set('Authorization', `Bearer ${tokenFor(OWNER_A)}`)
      .send({ otherShopId: 20 });
    expect(res.status).toBe(403);
  });

  it('report a clear error when the shops cannot be linked', async () => {
    sequelize.transaction.mockImplementationOnce(async (fn) => fn({}));
    Shop.findByPk.mockImplementation(async (id) => ({ id, name: `Shop ${id}`, organizationId: id }));
    const res = await request(app)
      .post('/api/admin/shops/10/branches')
      .set('Authorization', `Bearer ${superAdminToken()}`)
      .send({ otherShopId: 20 });
    expect(res.status).toBe(409);
  });
});

describe('GET /api/branches/overview', () => {
  const { getMetricsForRange } = require('../src/utils/businessMetrics');
  const { Expense, TillSession, Setting, CreditPayment, SupplierPayment, Sale, SaleReturn, TillMovement } = require('../src/models');

  it('is only for business owners', async () => {
    const res = await request(app).get('/api/branches/overview').set('Authorization', `Bearer ${tokenFor(MANAGER)}`);
    expect(res.status).toBe(403);
  });

  it('refuses dates it cannot read, or an end before the start', async () => {
    const auth = `Bearer ${tokenFor(OWNER_A)}`;
    expect((await request(app).get('/api/branches/overview?start=01/12/2026').set('Authorization', auth)).status).toBe(400);
    expect((await request(app).get('/api/branches/overview?start=2026-12-10&end=2026-12-01').set('Authorization', auth)).status).toBe(400);
    expect((await request(app).get('/api/branches/overview?start=2024-01-01&end=2026-12-01').set('Authorization', auth)).status).toBe(400);
  });

  it('gives each branch its figures and adds them up', async () => {
    Organization.findByPk.mockResolvedValue({ id: 7, name: 'Mukwano Stores' });
    Shop.findAll.mockResolvedValue([
      { id: 10, name: 'Ntinda', isActive: true },
      { id: 20, name: 'Wandegeya', isActive: true },
    ]);
    Shop.findByPk.mockResolvedValue(null); // subscription status: unknown
    Setting.findOne.mockResolvedValue({ currency: 'UGX' });
    getMetricsForRange.mockImplementation(async (shopId) => (shopId === 10
      ? { netSales: 100000, grossProfit: 30000, orderCount: 12, itemsSold: 40, refundTotal: 0 }
      : { netSales: 50000, grossProfit: 20000, orderCount: 5, itemsSold: 9, refundTotal: 1000 }));
    Expense.sum = jest.fn(async (column, { where }) => (where.shopId === 10 && !where.method ? '5000' : null));
    CreditPayment.sum = jest.fn().mockResolvedValue(null);
    SupplierPayment.sum = jest.fn().mockResolvedValue(null);
    Sale.findAll.mockResolvedValue([]);
    SaleReturn.findAll.mockResolvedValue([]);
    TillMovement.findAll.mockResolvedValue([]);
    TillSession.findOne.mockImplementation(async ({ where }) => (where.shopId === 20 ? { id: 3, shopId: 20, openedAt: new Date(), openingFloat: '20000' } : null));
    sequelize.query.mockImplementation(async (sql, { replacements } = {}) => {
      if (/FROM "products"/.test(sql)) {
        return [replacements.shopId === 10
          ? { products: 30, units: 500, costValue: 400000, retailValue: 600000, lowStock: 2, outOfStock: 1 }
          : { products: 10, units: 100, costValue: 90000, retailValue: 120000, lowStock: 0, outOfStock: 3 }];
      }
      if (/"balanceDue" > 0/.test(sql)) return [{ owed: replacements.shopId === 10 ? 70000 : 0, customers: replacements.shopId === 10 ? 2 : 0 }];
      return [];
    });

    const res = await request(app)
      .get('/api/branches/overview?start=2026-12-01&end=2026-12-02')
      .set('Authorization', `Bearer ${tokenFor(OWNER_A)}`);
    sequelize.query.mockReset();
    sequelize.query.mockResolvedValue([]);

    expect(res.status).toBe(200);
    expect(Shop.findAll.mock.calls[0][0].where).toEqual({ organizationId: 7 });
    const [ntinda, wandegeya] = res.body.branches;
    expect(ntinda).toMatchObject({ id: 10, current: true, sales: { net: 100000, orders: 12 }, grossProfit: 30000, expenses: 5000, netProfit: 25000, owed: { amount: 70000, customers: 2 }, till: { open: false } });
    expect(wandegeya).toMatchObject({ id: 20, current: false, expenses: 0, netProfit: 20000, till: { open: true, expectedCash: 20000 } });
    expect(wandegeya.trend).toHaveLength(7);
    expect(res.body.totals).toMatchObject({
      sales: { net: 150000, orders: 17, items: 49 },
      grossProfit: 50000,
      expenses: 5000,
      netProfit: 45000,
      stock: { costValue: 490000, retailValue: 720000, lowStock: 2, outOfStock: 4 },
      owed: { amount: 70000 },
      till: { open: 1 },
    });
    expect(res.body.currency).toBe('UGX');
    expect(res.body.mixedCurrency).toBe(false);
  });
});

describe('POST /api/branches (owner opens a new branch)', () => {
  const { Setting, Product, PendingSignup } = require('../src/models');
  const SINGLE_OWNER = { id: 70, role: 'Admin', name: 'Kato', username: 'kato', shopId: 30, ownerOrgId: null, isVerified: true, tokenVersion: 0 };

  function setUp({ owner = SINGLE_OWNER, firstAdmin = owner, from = {}, existingName = false, branchCount = 1 } = {}) {
    const ownerRow = { ...owner, password: 'hash-kato', totpSecret: 'enc', update: jest.fn(async function (v) { Object.assign(this, v); }) };
    const fromShop = { id: owner.shopId, name: 'Kato Stores', organizationId: owner.ownerOrgId, ownerPhone: '0700', businessType: 'Retail', ...from, update: jest.fn() };
    User.findByPk.mockImplementation(async (id) => (id === owner.id ? ownerRow : USERS[id] || null));
    User.findOne.mockImplementation(async ({ where }) => (where.role === 'Admin' && where.shopId ? firstAdmin : null));
    Shop.findByPk.mockImplementation(async (id) => (id === owner.shopId ? fromShop : null));
    Shop.findOne.mockResolvedValue(existingName ? { id: 99 } : null);
    PendingSignup.findOne.mockResolvedValue(null);
    Shop.count.mockResolvedValue(branchCount);
    Organization.create.mockResolvedValue({ id: 8, name: 'Kato Stores' });
    Organization.findByPk.mockResolvedValue(owner.ownerOrgId ? { id: owner.ownerOrgId, name: 'Kato Stores' } : null);
    Shop.create.mockImplementation(async (v) => ({ id: 31, ...v }));
    User.create.mockImplementation(async (v) => ({ id: 71, ...v }));
    Setting.findOne.mockResolvedValue({ currency: 'KES', vat: 16, receiptFooter: 'Asante', shopLogoUrl: 'logo.png', shopName: 'Kato Stores', phone: '0700' });
    Setting.create.mockResolvedValue({});
    Product.findAll.mockResolvedValue([
      { name: 'Sugar', sku: 'SUG1', category: 'Food', buyPrice: '4000', sellPrice: '5000', lowStock: 5, type: 'goods' },
      { name: 'Delivery', sku: null, category: 'Services', buyPrice: '0', sellPrice: '2000', lowStock: 0, type: 'service' },
    ]);
    Product.bulkCreate.mockResolvedValue([]);
    sequelize.transaction.mockImplementationOnce(async (fn) => fn({}));
    return { ownerRow, fromShop };
  }
  const post = (user, body) => request(app).post('/api/branches').set('Authorization', `Bearer ${tokenFor(user)}`).send(body);

  it('is refused for staff', async () => {
    const res = await request(app).post('/api/branches').set('Authorization', `Bearer ${signToken({ id: 2, role: 'Staff', shopId: 10 })}`).send({ name: 'X' });
    expect(res.status).toBe(403);
    expect(Shop.create).not.toHaveBeenCalled();
  });

  it('is refused for a branch manager who is not the owner', async () => {
    setUp({ owner: { ...MANAGER }, firstAdmin: { id: 1 } });
    const res = await post(MANAGER, { name: 'Kato Ntinda' });
    expect(res.status).toBe(403);
    expect(Shop.create).not.toHaveBeenCalled();
  });

  it('opens the first branch: creates the business, the shop, the owner login, settings and products', async () => {
    const { ownerRow, fromShop } = setUp();
    const res = await post(SINGLE_OWNER, { name: 'Kato Wandegeya', location: 'Wandegeya', phone: '0711', businessName: 'Kato Group' });

    expect(res.status).toBe(201);
    expect(Organization.create).toHaveBeenCalledWith({ name: 'Kato Group' }, expect.anything());
    expect(fromShop.update).toHaveBeenCalledWith({ organizationId: 8 }, expect.anything());
    expect(ownerRow.update).toHaveBeenCalledWith({ ownerOrgId: 8 }, expect.anything());

    const shop = Shop.create.mock.calls[0][0];
    expect(shop).toMatchObject({ name: 'Kato Wandegeya', location: 'Wandegeya', ownerPhone: '0711', organizationId: 8, businessType: 'Retail' });
    const trialDays = (shop.trialEndsAt - Date.now()) / 86400000;
    expect(trialDays).toBeGreaterThan(13.9);
    expect(trialDays).toBeLessThan(14.1);

    expect(User.create.mock.calls[0][0]).toMatchObject({
      username: 'kato', email: null, password: 'hash-kato', totpSecret: 'enc', role: 'Admin', shopId: 31, ownerOrgId: 8, isVerified: true,
    });
    expect(Setting.create.mock.calls[0][0]).toMatchObject({ shopId: 31, shopName: 'Kato Wandegeya', currency: 'KES', vat: 16, receiptFooter: 'Asante', shopLogoUrl: 'logo.png', phone: '0711', address: 'Wandegeya' });
    const copied = Product.bulkCreate.mock.calls[0][0];
    expect(copied).toHaveLength(2);
    expect(copied.every((p) => p.quantity === 0 && p.shopId === 31 && p.isActive === true)).toBe(true);
    expect(copied[0]).toMatchObject({ name: 'Sugar', sku: 'SUG1', sellPrice: '5000' });
    expect(res.body).toMatchObject({ branch: { id: 31, name: 'Kato Wandegeya' }, productsCopied: 2, organization: { id: 8 } });
  });

  it('can start empty: no products and default settings', async () => {
    setUp();
    const res = await post(SINGLE_OWNER, { name: 'Kato Wandegeya', copyProducts: false, copySettings: false });
    expect(res.status).toBe(201);
    expect(Product.bulkCreate).not.toHaveBeenCalled();
    expect(Setting.create.mock.calls[0][0]).toMatchObject({ currency: 'UGX', shopName: 'Kato Wandegeya' });
    expect(Setting.create.mock.calls[0][0]).not.toHaveProperty('shopLogoUrl');
  });

  it('refuses a shop name that is already taken', async () => {
    setUp({ existingName: true });
    const res = await post(SINGLE_OWNER, { name: 'Kato Stores' });
    expect(res.status).toBe(409);
    expect(Shop.create).not.toHaveBeenCalled();
  });

  it('adds to an existing business, up to the branch limit', async () => {
    setUp({ owner: OWNER_A, branchCount: 10 });
    const res = await post(OWNER_A, { name: 'Branch eleven' });
    expect(res.status).toBe(409);
    expect(Organization.create).not.toHaveBeenCalled();
    expect(Shop.create).not.toHaveBeenCalled();
  });

  it('lets the owner of a business add a branch without creating another business', async () => {
    setUp({ owner: OWNER_A, branchCount: 2 });
    const res = await post(OWNER_A, { name: 'Mukwano Kireka' });
    expect(res.status).toBe(201);
    expect(Organization.create).not.toHaveBeenCalled();
    expect(Shop.create.mock.calls[0][0].organizationId).toBe(7);
  });
});

describe('stock across branches', () => {
  const { groupAcrossBranches } = require('../src/utils/branchStock');
  const shops = [{ id: 10, name: 'Ntinda' }, { id: 20, name: 'Wandegeya' }];

  it('puts the same product from each branch on one row, by SKU or name', () => {
    const rows = groupAcrossBranches([
      { id: 1, shopId: 10, name: 'Sugar 1kg', sku: 'SUG1', quantity: 12, lowStock: 5, sellPrice: '5000' },
      { id: 2, shopId: 20, name: 'Sugar (1kg)', sku: 'sug1', quantity: 2, lowStock: 5, sellPrice: '5200' },
      { id: 3, shopId: 10, name: 'Salt', sku: null, quantity: 0, lowStock: 5 },
      { id: 4, shopId: 20, name: 'salt ', sku: 'SLT', quantity: 30, lowStock: 5 },
      { id: 5, shopId: 20, name: 'Rice', sku: null, quantity: 7, lowStock: 5 },
    ], shops);
    expect(rows.map((r) => r.name)).toEqual(['Rice', 'Salt', 'Sugar 1kg']);
    const sugar = rows.find((r) => r.sku === 'SUG1');
    expect(sugar.branches.map((b) => b && [b.shopId, b.quantity, b.level])).toEqual([[10, 12, 'ok'], [20, 2, 'low']]);
    expect(sugar.total).toBe(14);
    const salt = rows.find((r) => r.name.toLowerCase().startsWith('salt'));
    expect(salt.branches.map((b) => b && b.level)).toEqual(['out', 'ok']);
    const rice = rows.find((r) => r.name === 'Rice');
    expect(rice.branches[0]).toBeNull();
  });

  it('GET /api/branches/stock is for the owner and needs a search', async () => {
    let res = await request(app).get('/api/branches/stock?q=sugar').set('Authorization', `Bearer ${tokenFor(MANAGER)}`);
    expect(res.status).toBe(403);
    res = await request(app).get('/api/branches/stock?q=s').set('Authorization', `Bearer ${tokenFor(OWNER_A)}`);
    expect(res.status).toBe(400);
  });

  it('searches only the owner’s branches, current branch first', async () => {
    const { Product } = require('../src/models');
    Shop.findAll.mockResolvedValue([{ id: 20, name: 'Wandegeya' }, { id: 10, name: 'Ntinda' }]);
    Product.findAll.mockResolvedValueOnce([
      { id: 1, shopId: 10, name: 'Sugar', sku: null, quantity: 3, lowStock: 5 },
      { id: 2, shopId: 20, name: 'Sugar', sku: null, quantity: 9, lowStock: 5 },
    ]);
    const res = await request(app).get('/api/branches/stock?q=sug').set('Authorization', `Bearer ${tokenFor(OWNER_A)}`);
    expect(res.status).toBe(200);
    expect(Shop.findAll.mock.calls[0][0].where).toEqual({ organizationId: 7 });
    expect(Product.findAll.mock.calls[0][0].where.shopId).toBeDefined();
    expect(res.body.branches.map((b) => b.id)).toEqual([10, 20]);
    expect(res.body.products[0].branches.map((b) => b.quantity)).toEqual([3, 9]);
  });
});
