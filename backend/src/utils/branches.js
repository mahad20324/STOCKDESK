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

module.exports = { SHARED_FIELDS, syncOwnerLogins, findShopOwner, linkShops, unlinkShop, listBranches };
