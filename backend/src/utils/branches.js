// Branches: several shops owned by one business (models/organization.js).
//
// The owner has one login per branch, all carrying users.ownerOrgId. They
// act as one account: the same password and two-step sign-in, kept in step
// here whenever one of them changes. Every other part of StockDesk keeps
// working per shop, unchanged.

const { Op } = require('sequelize');

// Fields every login of the same owner shares.
const SHARED_FIELDS = ['password', 'totpSecret', 'totpPendingSecret', 'totpEnabledAt', 'totpLastStep', 'totpRecoveryCodes'];

function getModels() {
  // Required lazily, like utils/subscription.js, so models can load this file.
  return require('../models');
}

function sharedValues(user) {
  return Object.fromEntries(SHARED_FIELDS.map((key) => [key, user[key] ?? null]));
}

// Copies the owner's password and two-step settings from `user` to their
// logins in the other branches. With endSessions, those logins are signed
// out too (password change or reset, "sign out everywhere"). Does nothing
// for anyone who is not a business owner.
async function syncOwnerLogins(user, { endSessions = false, transaction } = {}) {
  if (!user || !user.ownerOrgId) return 0;
  const { User, sequelize } = getModels();
  const values = sharedValues(user);
  if (endSessions) values.tokenVersion = sequelize.literal('"tokenVersion" + 1');
  const result = await User.update(values, {
    where: { ownerOrgId: user.ownerOrgId, id: { [Op.ne]: user.id } },
    transaction,
  });
  return Array.isArray(result) ? result[0] : 0;
}

// The shop's owner: its first Admin, the account that signed the shop up.
// Same rule billing uses to find who to email.
async function findShopOwner(shopId, transaction) {
  const { User } = getModels();
  return User.findOne({ where: { shopId, role: 'Admin' }, order: [['createdAt', 'ASC']], transaction });
}

// Groups two shops as branches of one business. Either may already be in a
// group (the other then joins it); both in different groups is refused.
// The joining shop's owner login takes the group's password and two-step
// settings, and its old sessions end. Returns { organization, joined }.
async function linkShops({ shopId, otherShopId, name, transaction }) {
  const { Shop, Organization } = getModels();
  const fail = (status, message) => Object.assign(new Error(message), { status });

  if (!shopId || !otherShopId || Number(shopId) === Number(otherShopId)) throw fail(400, 'Choose two different shops.');
  const [shop, other] = await Promise.all([
    Shop.findByPk(shopId, { transaction }),
    Shop.findByPk(otherShopId, { transaction }),
  ]);
  if (!shop || !other) throw fail(404, 'Shop not found.');
  if (shop.organizationId && shop.organizationId === other.organizationId) throw fail(409, 'These shops are already branches of the same business.');
  if (shop.organizationId && other.organizationId) {
    throw fail(409, 'Both shops already belong to different businesses. Remove one from its group first.');
  }

  const [owner, otherOwner] = await Promise.all([findShopOwner(shop.id, transaction), findShopOwner(other.id, transaction)]);
  if (!owner || !otherOwner) throw fail(409, `${!owner ? shop.name : other.name} has no owner account to link.`);

  // The shop already in a group (or else the first one) leads: its owner's
  // password becomes the password for every branch.
  const [lead, leadOwner, joining, joiningOwner] = other.organizationId && !shop.organizationId
    ? [other, otherOwner, shop, owner]
    : [shop, owner, other, otherOwner];

  let organization = lead.organizationId ? await Organization.findByPk(lead.organizationId, { transaction }) : null;
  if (!organization) {
    const cleanName = String(name || '').trim().slice(0, 120) || lead.name;
    organization = await Organization.create({ name: cleanName }, { transaction });
    await lead.update({ organizationId: organization.id }, { transaction });
  }
  if (leadOwner.ownerOrgId !== organization.id) {
    await leadOwner.update({ ownerOrgId: organization.id }, { transaction });
  }

  await joining.update({ organizationId: organization.id }, { transaction });
  await joiningOwner.update(
    {
      ...sharedValues(leadOwner),
      ownerOrgId: organization.id,
      tokenVersion: (joiningOwner.tokenVersion || 0) + 1,
      failedLoginCount: 0,
      lockedUntil: null,
    },
    { transaction }
  );

  return { organization, lead, joining, leadOwner, joiningOwner };
}

// Takes a shop out of its business group. Its owner login keeps the shared
// password but stops being linked; the shop and all its records are
// untouched. An empty group is removed.
async function unlinkShop({ shopId, transaction }) {
  const { Shop, User, Organization } = getModels();
  const shop = await Shop.findByPk(shopId, { transaction });
  if (!shop) throw Object.assign(new Error('Shop not found.'), { status: 404 });
  const organizationId = shop.organizationId;
  if (!organizationId) throw Object.assign(new Error('This shop is not part of a business group.'), { status: 409 });

  await User.update({ ownerOrgId: null }, { where: { shopId: shop.id, ownerOrgId: organizationId }, transaction });
  await shop.update({ organizationId: null }, { transaction });
  const left = await Shop.count({ where: { organizationId }, transaction });
  if (!left) await Organization.destroy({ where: { id: organizationId }, transaction });
  return { shop, organizationId, remaining: left };
}

// The branches the signed-in owner can switch between, in name order.
async function listBranches(organizationId) {
  const { Shop } = getModels();
  if (!organizationId) return [];
  return Shop.findAll({
    where: { organizationId },
    attributes: ['id', 'name', 'slug', 'isActive', 'location'],
    order: [['name', 'ASC']],
  });
}

// A business can hold this many branches before the owner has to ask
// StockDesk support (keeps one account from creating shops without end).
const MAX_BRANCHES = 10;

// Settings a new branch takes from the branch it is opened from: how
// receipts look and how the shop works, but not its name, address or phone.
const COPIED_SETTINGS = [
  'currency', 'vat', 'receiptHeader', 'receiptFooter', 'maxDiscountPercent', 'shopLogoUrl',
  'autoEmailReceipts', 'autoEmailPaymentThanks', 'autoEmailReminders', 'reminderDaysBefore', 'reminderRepeatDays',
  'ownerDailySummary',
];

// Product details a new branch takes. Stock always starts at zero: the goods
// are in the other branch, not this one.
const COPIED_PRODUCT_FIELDS = ['name', 'sku', 'category', 'buyPrice', 'sellPrice', 'wholesalePrice', 'wholesaleMinQty', 'lowStock', 'type'];
const PRODUCT_BATCH = 500;

const cleanText = (value, max) => {
  const text = String(value ?? '').trim().slice(0, max);
  return text || null;
};

// Who StockDesk emails about a shop's account: its owner (first Admin). A
// branch the owner opened has a login without an email (emails are unique),
// so fall back to the email on the owner's login in another branch.
async function findBillingContact(shopId, { attributes = ['id', 'name', 'username', 'email', 'isVerified', 'ownerOrgId'] } = {}) {
  const { User } = getModels();
  const owner = await User.findOne({ where: { shopId, role: 'Admin' }, attributes, order: [['createdAt', 'ASC']] });
  if (!owner || owner.email || !owner.ownerOrgId) return owner;
  const { Op } = require('sequelize');
  const linked = await User.findOne({
    where: { ownerOrgId: owner.ownerOrgId, email: { [Op.ne]: null } },
    attributes: ['email', 'isVerified'],
    order: [['createdAt', 'ASC']],
  });
  if (!linked) return owner;
  const contact = typeof owner.get === 'function' ? owner.get({ plain: true }) : { ...owner };
  return { ...contact, email: linked.email, isVerified: linked.isVerified };
}

// Whether this signed-in user may open a new branch: the business owner, or
// the owner of a single shop (its first Admin). Branch managers may not.
async function canAddBranch(user) {
  if (!user || user.role !== 'Admin' || !user.shopId) return false;
  if (user.ownerOrgId) return true;
  const owner = await findShopOwner(user.shopId);
  return Boolean(owner && owner.id === user.id);
}

// Opens a new branch from the owner's current shop: a new shop in the same
// business (the business is created on the first branch), the owner's
// login there with the same password and two-step sign-in, and, if asked,
// the current shop's settings and product list (stock at zero). Everything
// happens in one transaction. Returns { organization, shop, owner, productsCopied }.
async function createBranch({ ownerId, name, location, phone, businessName, copyProducts = true, copySettings = true, transaction }) {
  const { Shop, User, Setting, Product, Organization, PendingSignup } = getModels();
  const { generateUniqueShopSlug } = require('./shop');
  const { getBillingConfig } = require('./subscription');
  const { escapeLike } = require('./sql');
  const fail = (status, message) => Object.assign(new Error(message), { status });

  const branchName = cleanText(name, 120);
  if (!branchName || branchName.length < 2) throw fail(400, 'Enter a name for the new branch.');

  const owner = await User.findByPk(ownerId, { transaction });
  if (!owner || owner.role !== 'Admin' || !owner.shopId) throw fail(403, 'Only the business owner can open a new branch.');
  const from = await Shop.findByPk(owner.shopId, { transaction });
  if (!from) throw fail(404, 'Shop not found.');
  if (!owner.ownerOrgId) {
    const first = await findShopOwner(from.id, transaction);
    if (!first || first.id !== owner.id) throw fail(403, 'Only the business owner can open a new branch.');
  }

  // Shop names are how everyone signs in, so they must be unique.
  const { Op } = require('sequelize');
  const nameWhere = { [Op.iLike]: escapeLike(branchName) };
  const [nameTaken, namePending] = await Promise.all([
    Shop.findOne({ where: { name: nameWhere }, attributes: ['id'], transaction }),
    PendingSignup ? PendingSignup.findOne({ where: { shopName: nameWhere }, attributes: ['id'], transaction }) : null,
  ]);
  if (nameTaken || namePending) throw fail(409, `There is already a shop called "${branchName}". Choose another name, for example with the area: "${from.name} – ${cleanText(location, 40) || 'Town'}".`);

  let organization = from.organizationId ? await Organization.findByPk(from.organizationId, { transaction }) : null;
  if (organization) {
    const count = await Shop.count({ where: { organizationId: organization.id }, transaction });
    if (count >= MAX_BRANCHES) throw fail(409, `${organization.name} already has ${count} branches. Contact StockDesk support to add more.`);
  } else {
    organization = await Organization.create({ name: cleanText(businessName, 120) || from.name }, { transaction });
    await from.update({ organizationId: organization.id }, { transaction });
  }
  if (owner.ownerOrgId !== organization.id) await owner.update({ ownerOrgId: organization.id }, { transaction });

  const { branchTrialDays } = await getBillingConfig();
  const trialDays = Number.isFinite(Number(branchTrialDays)) ? Number(branchTrialDays) : 14;
  const shop = await Shop.create(
    {
      name: branchName,
      slug: await generateUniqueShopSlug(Shop, branchName),
      location: cleanText(location, 120),
      ownerPhone: cleanText(phone, 32) || from.ownerPhone || null,
      businessType: from.businessType || null,
      organizationId: organization.id,
      // Set here so the shop's own sign-up trial length does not apply.
      trialEndsAt: new Date(Date.now() + trialDays * 86400000),
    },
    { transaction }
  );

  const branchOwner = await User.create(
    {
      ...sharedValues(owner),
      name: owner.name,
      username: owner.username,
      email: null, // emails are unique; the owner's email stays on their first login
      role: 'Admin',
      shopId: shop.id,
      ownerOrgId: organization.id,
      isVerified: true,
      verificationToken: null,
      tokenVersion: 0,
    },
    { transaction }
  );

  const source = copySettings ? await Setting.findOne({ where: { shopId: from.id }, transaction }) : null;
  const copied = source ? Object.fromEntries(COPIED_SETTINGS.map((key) => [key, source[key]]).filter(([, v]) => v !== undefined)) : {};
  await Setting.create(
    {
      currency: 'UGX',
      ...copied,
      shopName: branchName,
      address: cleanText(location, 255) || '',
      phone: cleanText(phone, 32) || '',
      shopId: shop.id,
    },
    { transaction }
  );

  let productsCopied = 0;
  if (copyProducts) {
    const products = await Product.findAll({
      where: { shopId: from.id, isActive: true },
      attributes: COPIED_PRODUCT_FIELDS,
      order: [['id', 'ASC']],
      raw: true,
      transaction,
    });
    for (let i = 0; i < products.length; i += PRODUCT_BATCH) {
      const batch = products.slice(i, i + PRODUCT_BATCH).map((p) => ({ ...p, quantity: 0, isActive: true, shopId: shop.id }));
      await Product.bulkCreate(batch, { transaction });
      productsCopied += batch.length;
    }
  }

  return { organization, from, shop, owner: branchOwner, productsCopied };
}

module.exports = {
  SHARED_FIELDS,
  MAX_BRANCHES,
  syncOwnerLogins,
  findShopOwner,
  linkShops,
  unlinkShop,
  listBranches,
  canAddBranch,
  createBranch,
  findBillingContact,
};
