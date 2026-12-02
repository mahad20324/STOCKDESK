require('./setup');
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
