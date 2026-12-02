require('./setup');
const request = require('supertest');
const app = require('../src/app');
const { signToken, mockAuthUsers } = require('./helpers');
const { User, Shop, Product, StockIn, StockTransfer, StockTransferItem, sequelize } = require('../src/models');
const { findMatch } = require('../src/controllers/transferController');

// Business 7: owner logins 50 (shop 10, Ntinda) and 51 (shop 20, Wandegeya);
// 60 is the Wandegeya manager (Admin, no owner link); 61 is staff.
const OWNER_A = { id: 50, role: 'Admin', name: 'Owner', username: 'owner', shopId: 10, ownerOrgId: 7, tokenVersion: 0 };
const OWNER_B = { id: 51, role: 'Admin', name: 'Owner', username: 'owner', shopId: 20, ownerOrgId: 7, tokenVersion: 0 };
const MANAGER_B = { id: 60, role: 'Admin', name: 'Manager', username: 'manager', shopId: 20, ownerOrgId: null, tokenVersion: 0 };
const STAFF_B = { id: 61, role: 'Staff', name: 'Cashier', username: 'cashier', shopId: 20, ownerOrgId: null, tokenVersion: 0 };
const USERS = { 50: OWNER_A, 51: OWNER_B, 60: MANAGER_B, 61: STAFF_B };
const tokenFor = (u) => signToken({ id: u.id, role: u.role, shopId: u.shopId, tv: 0 });

const SHOPS = {
  10: { id: 10, name: 'Ntinda', organizationId: 7, isActive: true },
  20: { id: 20, name: 'Wandegeya', organizationId: 7, isActive: true },
  30: { id: 30, name: 'Other business', organizationId: 8, isActive: true },
};
const product = (id, extra = {}) => ({
  id, shopId: 10, name: `Product ${id}`, sku: `SKU${id}`, category: 'Food', buyPrice: '1000', sellPrice: '1500', wholesalePrice: null, lowStock: 5,
  quantity: 20, type: 'goods', isActive: true, save: jest.fn(), ...extra,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockAuthUsers();
  const fallback = User.findByPk.getMockImplementation();
  User.findByPk.mockImplementation(async (id, ...rest) => USERS[id] || fallback(id, ...rest));
  Shop.findByPk.mockImplementation(async (id) => SHOPS[id] || null);
  Shop.findOne.mockImplementation(async ({ where }) => {
    const s = SHOPS[where.id];
    return s && s.organizationId === where.organizationId ? s : null;
  });
  Shop.findAll.mockImplementation(async () => Object.values(SHOPS));
  [Product.findAll, Product.findByPk, Product.create, StockTransfer.create, StockTransfer.findByPk, StockTransferItem.findAll, StockTransferItem.create, StockIn.create]
    .forEach((fn) => fn.mockReset());
  sequelize.transaction.mockImplementation(async (fn) => (typeof fn === 'function' ? fn({ LOCK: { UPDATE: 'UPDATE' } }) : { commit: jest.fn(), rollback: jest.fn(), LOCK: { UPDATE: 'UPDATE' } }));
});

afterAll(() => {
  sequelize.transaction.mockReset();
});

describe('findMatch', () => {
  const theirs = [{ id: 1, name: 'Sugar 1kg', sku: 'SUG1' }, { id: 2, name: 'Salt', sku: null }];
  it('matches by SKU first, then by name, ignoring case and spaces', () => {
    expect(findMatch(theirs, { sku: ' sug1 ', name: 'Anything' }).id).toBe(1);
    expect(findMatch(theirs, { sku: null, name: 'salt ' }).id).toBe(2);
    expect(findMatch(theirs, { sku: 'NOPE', name: 'Rice' })).toBeNull();
  });
});

describe('POST /api/transfers (send)', () => {
  const send = (user, body) => request(app).post('/api/transfers').set('Authorization', `Bearer ${tokenFor(user)}`).send(body);

  it('is for admins only', async () => {
    const res = await send(STAFF_B, { toShopId: 10, items: [{ productId: 1, quantity: 1 }] });
    expect(res.status).toBe(403);
  });

  it('is for the business owner only', async () => {
    const res = await send(MANAGER_B, { toShopId: 10, items: [{ productId: 1, quantity: 1 }] });
    expect(res.status).toBe(403);
    expect(StockTransfer.create).not.toHaveBeenCalled();
  });

  it('refuses a branch outside the business, and the same branch', async () => {
    expect((await send(OWNER_A, { toShopId: 30, items: [{ productId: 1, quantity: 1 }] })).status).toBe(404);
    expect((await send(OWNER_A, { toShopId: 10, items: [{ productId: 1, quantity: 1 }] })).status).toBe(400);
  });

  it('refuses more than is in stock, services, and repeated products', async () => {
    Product.findAll.mockResolvedValueOnce([product(1, { quantity: 3 })]);
    let res = await send(OWNER_A, { toShopId: 20, items: [{ productId: 1, quantity: 5 }] });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Only 3/);

    Product.findAll.mockResolvedValueOnce([product(2, { type: 'service' })]);
    res = await send(OWNER_A, { toShopId: 20, items: [{ productId: 2, quantity: 1 }] });
    expect(res.status).toBe(400);

    res = await send(OWNER_A, { toShopId: 20, items: [{ productId: 1, quantity: 1 }, { productId: 1, quantity: 2 }] });
    expect(res.status).toBe(400);
    expect(StockTransfer.create).not.toHaveBeenCalled();
  });

  it('takes the stock out of this branch and records each line with its match', async () => {
    const sugar = product(1, { name: 'Sugar 1kg', sku: 'SUG1', quantity: 20 });
    const rice = product(2, { name: 'Rice', sku: null, quantity: 8 });
    Product.findAll
      .mockResolvedValueOnce([sugar, rice]) // ours, locked
      .mockResolvedValueOnce([{ id: 91, name: 'Sugar (1kg)', sku: 'sug1', isActive: true }]); // theirs
    StockTransfer.create.mockResolvedValue({ id: 5 });
    StockTransfer.findByPk.mockResolvedValue({ id: 5, fromShopId: 10, toShopId: 20, status: 'sent', items: [{ id: 1, name: 'Sugar 1kg', quantity: 5, unitCost: '1000' }, { id: 2, name: 'Rice', quantity: 8, unitCost: '1000' }] });

    const res = await send(OWNER_A, { toShopId: 20, note: 'For the weekend', items: [{ productId: 1, quantity: 5 }, { productId: 2, quantity: 8 }] });

    expect(res.status).toBe(201);
    expect(sugar.quantity).toBe(15);
    expect(rice.quantity).toBe(0);
    expect(StockTransfer.create.mock.calls[0][0]).toMatchObject({ organizationId: 7, fromShopId: 10, toShopId: 20, status: 'sent', note: 'For the weekend', sentByUserId: 50 });
    const [first, second] = StockTransferItem.create.mock.calls.map(([v]) => v);
    expect(first).toMatchObject({ transferId: 5, fromProductId: 1, toProductId: 91, name: 'Sugar 1kg', quantity: 5, unitCost: '1000' });
    expect(second).toMatchObject({ fromProductId: 2, toProductId: null, quantity: 8 });
    expect(res.body.transfer).toMatchObject({ number: 'TR-0005', direction: 'out', units: 13, value: 13000 });
  });
});

describe('POST /api/transfers/:id/receive', () => {
  const sentTransfer = (extra = {}) => ({ id: 5, organizationId: 7, fromShopId: 10, toShopId: 20, status: 'sent', save: jest.fn(), ...extra });
  const item = (id, extra = {}) => ({ id, transferId: 5, fromProductId: id, toProductId: null, name: `Item ${id}`, sku: null, category: 'Food', unitCost: '1000', sellPrice: '1500', wholesalePrice: null, lowStock: 5, quantity: 10, receivedQuantity: null, save: jest.fn(), ...extra });
  const receive = (user, body = {}) => request(app).post('/api/transfers/5/receive').set('Authorization', `Bearer ${tokenFor(user)}`).send(body);

  it('only the receiving branch can receive', async () => {
    StockTransfer.findByPk.mockResolvedValueOnce(sentTransfer());
    const res = await receive(OWNER_A);
    expect(res.status).toBe(403);
  });

  it('refuses a transfer that is not on its way any more', async () => {
    StockTransfer.findByPk.mockResolvedValueOnce(sentTransfer({ status: 'cancelled' }));
    const res = await receive(MANAGER_B);
    expect(res.status).toBe(409);
  });

  it('adds what arrived to the matching product, records a delivery, and notes the shortage', async () => {
    const t = sentTransfer();
    const line = item(1, { toProductId: 91, quantity: 10 });
    const theirs = { id: 91, name: 'Item 1', sku: null, isActive: true };
    const locked = { id: 91, quantity: 4, buyPrice: '900', save: jest.fn() };
    StockTransfer.findByPk.mockResolvedValueOnce(t).mockResolvedValueOnce({ ...t, status: 'received', items: [{ ...line, receivedQuantity: 8 }] });
    StockTransferItem.findAll.mockResolvedValue([line]);
    Product.findAll.mockResolvedValueOnce([theirs]);
    Product.findByPk.mockResolvedValueOnce(locked);

    const res = await receive(MANAGER_B, { items: [{ id: 1, receivedQuantity: 8 }], note: '2 broken' });

    expect(res.status).toBe(200);
    expect(locked.quantity).toBe(12);
    expect(locked.buyPrice).toBe('900'); // the branch's own cost price is kept
    expect(StockIn.create.mock.calls[0][0]).toMatchObject({ productId: 91, quantity: 8, costPrice: '1000', supplier: 'Transfer from Ntinda', notes: 'TR-0005', shopId: 20, addedByUserId: 60 });
    expect(line.receivedQuantity).toBe(8);
    expect(t).toMatchObject({ status: 'received', receivedByUserId: 60, receiveNote: '2 broken' });
    expect(res.body.transfer.shortage).toBe(2);
  });

  it('adds a product the receiving branch did not have, with the sender’s details', async () => {
    const t = sentTransfer();
    const line = item(2, { name: 'Blue Band 500g', sku: 'BB500', quantity: 6 });
    StockTransfer.findByPk.mockResolvedValueOnce(t).mockResolvedValueOnce({ ...t, status: 'received', items: [line] });
    StockTransferItem.findAll.mockResolvedValue([line]);
    Product.findAll.mockResolvedValueOnce([]);
    Product.create.mockImplementation(async (v) => ({ id: 77, ...v }));
    Product.findByPk.mockImplementation(async () => ({ id: 77, quantity: 0, buyPrice: '1000', save: jest.fn() }));

    const res = await receive(OWNER_B);

    expect(res.status).toBe(200);
    expect(Product.create.mock.calls[0][0]).toMatchObject({ name: 'Blue Band 500g', sku: 'BB500', category: 'Food', buyPrice: '1000', sellPrice: '1500', quantity: 0, type: 'goods', shopId: 20 });
    expect(res.body.newProducts).toBe(1);
    expect(line.toProductId).toBe(77);
  });

  it('refuses a received count above what was sent', async () => {
    StockTransfer.findByPk.mockResolvedValueOnce(sentTransfer());
    StockTransferItem.findAll.mockResolvedValue([item(1, { quantity: 3 })]);
    Product.findAll.mockResolvedValueOnce([]);
    const res = await receive(MANAGER_B, { items: [{ id: 1, receivedQuantity: 4 }] });
    expect(res.status).toBe(400);
    expect(StockIn.create).not.toHaveBeenCalled();
  });
});

describe('POST /api/transfers/:id/cancel', () => {
  const cancel = (user) => request(app).post('/api/transfers/5/cancel').set('Authorization', `Bearer ${tokenFor(user)}`).send({});

  it('puts the stock back in the sending branch', async () => {
    const t = { id: 5, organizationId: 7, fromShopId: 10, toShopId: 20, status: 'sent', save: jest.fn() };
    const sugar = product(1, { quantity: 15 });
    StockTransfer.findByPk.mockResolvedValueOnce(t).mockResolvedValueOnce({ ...t, status: 'cancelled', items: [] });
    StockTransferItem.findAll.mockResolvedValue([{ fromProductId: 1, quantity: 5 }]);
    Product.findAll.mockResolvedValueOnce([sugar]);
    const res = await cancel(OWNER_A);
    expect(res.status).toBe(200);
    expect(sugar.quantity).toBe(20);
    expect(t.status).toBe('cancelled');
  });

  it('the receiving branch’s manager cannot cancel', async () => {
    StockTransfer.findByPk.mockResolvedValueOnce({ id: 5, organizationId: 7, fromShopId: 10, toShopId: 20, status: 'sent' });
    const res = await cancel(MANAGER_B);
    expect(res.status).toBe(403);
  });

  it('cannot cancel after it was received', async () => {
    StockTransfer.findByPk.mockResolvedValueOnce({ id: 5, organizationId: 7, fromShopId: 10, toShopId: 20, status: 'received' });
    const res = await cancel(OWNER_A);
    expect(res.status).toBe(409);
  });
});
