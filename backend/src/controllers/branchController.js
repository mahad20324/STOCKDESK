const { Shop, User, Organization } = require('../models');
const { listBranches } = require('../utils/branches');
const { getShopStatus } = require('../utils/subscription');
const auditController = require('./auditController');
const { sessionBody } = require('./authController');

// GET /api/branches - the business this owner runs and its branches. Anyone
// who is not a business owner gets an empty list, so the app simply shows no
// branch switcher.
exports.list = async (req, res, next) => {
  try {
    const organizationId = req.user.ownerOrgId;
    if (!organizationId) return res.json({ organization: null, currentShopId: req.user.shopId, branches: [] });

    const [organization, shops] = await Promise.all([
      Organization.findByPk(organizationId, { attributes: ['id', 'name'] }),
      listBranches(organizationId),
    ]);
    res.json({
      organization: organization ? { id: organization.id, name: organization.name } : null,
      currentShopId: req.user.shopId,
      branches: shops.map((shop) => ({
        id: shop.id,
        name: shop.name,
        location: shop.location || null,
        isActive: shop.isActive !== false,
        current: shop.id === req.user.shopId,
      })),
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/branches/switch { shopId } - signs the owner in to their own
// login in another branch of the same business. The browser only names the
// branch; which login to use is decided here, never taken from the request.
exports.switchBranch = async (req, res, next) => {
  try {
    const organizationId = req.user.ownerOrgId;
    if (!organizationId) {
      return res.status(403).json({ message: 'Only the business owner can switch between branches.' });
    }
    const shopId = Number.parseInt(req.body?.shopId, 10);
    if (!Number.isInteger(shopId) || shopId <= 0) return res.status(400).json({ message: 'Choose a branch.' });
    if (shopId === req.user.shopId) return res.status(400).json({ message: 'You are already in this branch.' });

    const shop = await Shop.findOne({ where: { id: shopId, organizationId }, attributes: ['id', 'name', 'slug', 'isActive'] });
    if (!shop) return res.status(404).json({ message: 'That branch was not found.' });

    const status = await getShopStatus(shop.id).catch(() => null);
    if (shop.isActive === false || status?.disabled) {
      return res.status(403).json({ message: `${shop.name} has been disabled. Please contact StockDesk support.` });
    }

    const target = await User.findOne({ where: { shopId: shop.id, ownerOrgId: organizationId, role: 'Admin' } });
    if (!target) return res.status(404).json({ message: 'Your login for that branch is missing. Please contact StockDesk support.' });

    const from = await Shop.findByPk(req.user.shopId, { attributes: ['id', 'name'] });
    await Promise.all([
      auditController.logAction(req.user.id, req.user.shopId, 'SWITCH_BRANCH', 'SHOP', shop.id, { to: shop.name }, req),
      auditController.logAction(target.id, shop.id, 'SWITCH_BRANCH', 'SHOP', shop.id, { from: from?.name || null }, req),
    ]);

    res.json(await sessionBody(target, shop));
  } catch (error) {
    next(error);
  }
};
