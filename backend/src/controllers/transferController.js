const { Op } = require('sequelize');
const { Shop, User, Product, StockIn, StockTransfer, StockTransferItem, sequelize } = require('../models');
const auditController = require('./auditController');

const MAX_LINES = 500;
const pad = (n) => String(n).padStart(4, '0');
const numberOf = (transfer) => `TR-${pad(transfer.id)}`;
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
const clean = (v, max) => {
  const text = String(v ?? '').trim().slice(0, max);
  return text || null;
};
const fail = (status, message) => Object.assign(new Error(message), { status });

function serialize(transfer, shopId, shopNames) {
  const items = (transfer.items || []).map((i) => ({
    id: i.id,
    fromProductId: i.fromProductId,
    toProductId: i.toProductId,
    name: i.name,
    sku: i.sku,
    unitCost: money(i.unitCost),
    quantity: i.quantity,
    receivedQuantity: i.receivedQuantity,
    shortage: i.receivedQuantity == null ? 0 : Math.max(0, i.quantity - i.receivedQuantity),
  }));
  return {
    id: transfer.id,
    number: numberOf(transfer),
    status: transfer.status,
    direction: transfer.fromShopId === shopId ? 'out' : 'in',
    from: { id: transfer.fromShopId, name: shopNames.get(transfer.fromShopId) || 'Another branch' },
    to: { id: transfer.toShopId, name: shopNames.get(transfer.toShopId) || 'Another branch' },
    note: transfer.note,
    receiveNote: transfer.receiveNote,
    sentBy: transfer.sentBy ? transfer.sentBy.name : null,
    receivedBy: transfer.receivedBy ? transfer.receivedBy.name : null,
    createdAt: transfer.createdAt,
    receivedAt: transfer.receivedAt,
    cancelledAt: transfer.cancelledAt,
    lines: items.length,
    units: items.reduce((s, i) => s + i.quantity, 0),
    value: money(items.reduce((s, i) => s + i.quantity * i.unitCost, 0)),
    shortage: items.reduce((s, i) => s + i.shortage, 0),
    items,
  };
}

async function shopNamesFor(transfers) {
  const ids = [...new Set(transfers.flatMap((t) => [t.fromShopId, t.toShopId]))];
  const shops = ids.length ? await Shop.findAll({ where: { id: { [Op.in]: ids } }, attributes: ['id', 'name'] }) : [];
  return new Map(shops.map((s) => [s.id, s.name]));
}

const includes = [
  { model: StockTransferItem, as: 'items' },
  { model: User, as: 'sentBy', attributes: ['id', 'name'] },
  { model: User, as: 'receivedBy', attributes: ['id', 'name'] },
];

// The owner's current shop and the business it belongs to, for sending.
async function ownerContext(req) {
  if (!req.user.ownerOrgId) throw fail(403, 'Only the business owner can send stock between branches.');
  const shop = await Shop.findByPk(req.user.shopId, { attributes: ['id', 'name', 'organizationId', 'isActive'] });
  if (!shop || shop.organizationId !== req.user.ownerOrgId) throw fail(403, 'This shop is not part of your business.');
  return shop;
}

async function destinationShop(req, from, shopId) {
  const id = Number.parseInt(shopId, 10);
  if (!Number.isInteger(id) || id <= 0) throw fail(400, 'Choose the branch to send to.');
  if (id === from.id) throw fail(400, 'Choose a different branch to send to.');
  const to = await Shop.findOne({ where: { id, organizationId: from.organizationId }, attributes: ['id', 'name', 'isActive'] });
  if (!to) throw fail(404, 'That branch was not found in your business.');
  if (to.isActive === false) throw fail(409, `${to.name} has been disabled.`);
  return to;
}

const norm = (v) => String(v || '').trim().toLowerCase();

// Finds the receiving branch's product for a transfer line: same SKU first,
// then the same name. `products` are the receiving branch's products.
function findMatch(products, { sku, name }) {
  const s = norm(sku);
  if (s) {
    const bySku = products.find((p) => norm(p.sku) === s);
    if (bySku) return bySku;
  }
  const n = norm(name);
  return products.find((p) => norm(p.name) === n) || null;
}

const sendErr = (res, next, error) => (error.status ? res.status(error.status).json({ message: error.message }) : next(error));

// GET /api/transfers - transfers into and out of this branch, newest first.
exports.list = async (req, res, next) => {
  try {
    const shopId = req.user.shopId;
    const where = { [Op.or]: [{ fromShopId: shopId }, { toShopId: shopId }] };
    if (['sent', 'received', 'cancelled'].includes(req.query.status)) where.status = req.query.status;
    const transfers = await StockTransfer.findAll({ where, include: includes, order: [['createdAt', 'DESC']], limit: 100 });
    const names = await shopNamesFor(transfers);
    const rows = transfers.map((t) => serialize(t, shopId, names));
    res.json({
      transfers: rows,
      waiting: rows.filter((t) => t.direction === 'in' && t.status === 'sent').length,
      canSend: Boolean(req.user.ownerOrgId),
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/transfers/destinations - branches the owner can send to.
exports.destinations = async (req, res, next) => {
  try {
    const from = await ownerContext(req);
    const shops = await Shop.findAll({
      where: { organizationId: from.organizationId, id: { [Op.ne]: from.id } },
      attributes: ['id', 'name', 'isActive'],
      order: [['name', 'ASC']],
    });
    res.json({ branches: shops.map((s) => ({ id: s.id, name: s.name, isActive: s.isActive !== false })) });
  } catch (error) {
    sendErr(res, next, error);
  }
};

// GET /api/transfers/destinations/:shopId/products - what the other branch
// already stocks, so the owner sees its quantity and whether a product is new
// there before sending.
exports.destinationProducts = async (req, res, next) => {
  try {
    const from = await ownerContext(req);
    const to = await destinationShop(req, from, req.params.shopId);
    const products = await Product.findAll({
      where: { shopId: to.id, isActive: true },
      attributes: ['id', 'name', 'sku', 'quantity', 'type'],
      order: [['name', 'ASC']],
    });
    res.json({ branch: { id: to.id, name: to.name }, products: products.map((p) => ({ id: p.id, name: p.name, sku: p.sku, quantity: Number(p.quantity) || 0, type: p.type })) });
  } catch (error) {
    sendErr(res, next, error);
  }
};

// POST /api/transfers { toShopId, note?, items: [{ productId, quantity }] }
// The owner sends stock from the branch they are in. The stock leaves this
// branch now and is on its way until the other branch receives it.
exports.create = async (req, res, next) => {
  try {
    const from = await ownerContext(req);
    const to = await destinationShop(req, from, req.body?.toShopId);
    const list = Array.isArray(req.body?.items) ? req.body.items : [];
    if (!list.length) throw fail(400, 'Add at least one product to send.');
    if (list.length > MAX_LINES) throw fail(400, `Send at most ${MAX_LINES} products at a time.`);
    const lines = list.map((item) => ({ productId: Number.parseInt(item?.productId, 10), quantity: Number(item?.quantity) }));
    if (lines.some((l) => !Number.isInteger(l.productId) || !Number.isInteger(l.quantity) || l.quantity <= 0)) {
      throw fail(400, 'Each product needs a whole number to send, more than 0.');
    }
    if (new Set(lines.map((l) => l.productId)).size !== lines.length) throw fail(400, 'Each product can only be on a transfer once.');

    const transfer = await sequelize.transaction(async (transaction) => {
      const products = await Product.findAll({
        where: { id: { [Op.in]: lines.map((l) => l.productId) }, shopId: from.id },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const byId = new Map(products.map((p) => [p.id, p]));
      for (const line of lines) {
        const p = byId.get(line.productId);
        if (!p) throw fail(404, 'One of the products was not found in this branch.');
        if (p.type === 'service') throw fail(400, `${p.name} is a service and has no stock to send.`);
        const have = Number(p.quantity) || 0;
        if (line.quantity > have) throw fail(409, `Only ${have} ${p.name} in stock here; you tried to send ${line.quantity}.`);
      }
      const theirs = await Product.findAll({ where: { shopId: to.id }, attributes: ['id', 'name', 'sku', 'isActive'], transaction });
      const active = theirs.filter((p) => p.isActive !== false);

      const created = await StockTransfer.create({
        organizationId: from.organizationId,
        fromShopId: from.id,
        toShopId: to.id,
        status: 'sent',
        note: clean(req.body?.note, 1000),
        sentByUserId: req.user.id,
      }, { transaction });

      for (const line of lines) {
        const p = byId.get(line.productId);
        p.quantity = (Number(p.quantity) || 0) - line.quantity;
        await p.save({ transaction });
        const match = findMatch(active, p);
        await StockTransferItem.create({
          transferId: created.id,
          fromProductId: p.id,
          toProductId: match ? match.id : null,
          name: p.name,
          sku: p.sku || null,
          category: p.category || null,
          unitCost: p.buyPrice || 0,
          sellPrice: p.sellPrice ?? null,
          wholesalePrice: p.wholesalePrice ?? null,
          lowStock: p.lowStock ?? null,
          quantity: line.quantity,
        }, { transaction });
      }
      return created;
    });

    const full = await StockTransfer.findByPk(transfer.id, { include: includes });
    const names = new Map([[from.id, from.name], [to.id, to.name]]);
    const body = serialize(full, from.id, names);
    const details = { number: body.number, from: from.name, to: to.name, lines: body.lines, units: body.units };
    await Promise.all([
      auditController.logAction(req.user.id, from.id, 'TRANSFER_SENT', 'STOCK_TRANSFER', transfer.id, details, req),
      auditController.logAction(req.user.id, to.id, 'TRANSFER_SENT', 'STOCK_TRANSFER', transfer.id, details, req),
    ]);
    res.status(201).json({ transfer: body });
  } catch (error) {
    sendErr(res, next, error);
  }
};

// POST /api/transfers/:id/receive { items?: [{ id, receivedQuantity }], note? }
// The receiving branch records what arrived. Each line goes into the
// matching product (same SKU, else same name), or a new product is added
// with the sender's details. Anything short is recorded as missing.
exports.receive = async (req, res, next) => {
  try {
    const shopId = req.user.shopId;
    const given = new Map((Array.isArray(req.body?.items) ? req.body.items : []).map((i) => [Number(i?.id), i?.receivedQuantity]));

    const result = await sequelize.transaction(async (transaction) => {
      const transfer = await StockTransfer.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!transfer || (transfer.toShopId !== shopId && transfer.fromShopId !== shopId)) throw fail(404, 'Transfer not found.');
      if (transfer.toShopId !== shopId) throw fail(403, 'Only the branch receiving the goods can receive them.');
      if (transfer.status !== 'sent') throw fail(409, `This transfer was already ${transfer.status}.`);

      const items = await StockTransferItem.findAll({ where: { transferId: transfer.id }, order: [['id', 'ASC']], transaction });
      const fromShop = await Shop.findByPk(transfer.fromShopId, { attributes: ['id', 'name'], transaction });
      // Matched without locking the whole list; each product is locked only
      // when its stock changes, so the till keeps selling meanwhile.
      const ours = await Product.findAll({ where: { shopId }, attributes: ['id', 'name', 'sku', 'isActive'], transaction });
      const active = ours.filter((p) => p.isActive !== false);
      let units = 0;
      let added = 0;

      for (const item of items) {
        const raw = given.has(item.id) ? given.get(item.id) : item.quantity;
        const received = Number(raw);
        if (!Number.isInteger(received) || received < 0 || received > item.quantity) {
          throw fail(400, `For ${item.name}, enter a whole number from 0 to ${item.quantity}.`);
        }
        let product = item.toProductId ? ours.find((p) => p.id === item.toProductId && p.isActive !== false) : null;
        if (!product) product = findMatch(active, item);
        if (!product && received > 0) {
          product = await Product.create({
            name: item.name,
            sku: item.sku,
            category: item.category || 'General',
            buyPrice: item.unitCost || 0,
            sellPrice: item.sellPrice ?? item.unitCost ?? 0,
            wholesalePrice: item.wholesalePrice ?? null,
            lowStock: item.lowStock ?? 5,
            quantity: 0,
            type: 'goods',
            isActive: true,
            shopId,
          }, { transaction });
          ours.push(product);
          active.push(product);
          added += 1;
        }
        if (product && received > 0) {
          product = await Product.findByPk(product.id, { transaction, lock: transaction.LOCK.UPDATE });
          product.quantity = (Number(product.quantity) || 0) + received;
          if (!Number(product.buyPrice) && Number(item.unitCost)) product.buyPrice = item.unitCost;
          await product.save({ transaction });
          await StockIn.create({
            productId: product.id,
            quantity: received,
            costPrice: item.unitCost,
            supplier: `Transfer from ${fromShop?.name || 'another branch'}`,
            notes: numberOf(transfer),
            addedByUserId: req.user.id,
            shopId,
          }, { transaction });
        }
        item.receivedQuantity = received;
        if (product) item.toProductId = product.id;
        await item.save({ transaction });
        units += received;
      }

      transfer.status = 'received';
      transfer.receivedAt = new Date();
      transfer.receivedByUserId = req.user.id;
      transfer.receiveNote = clean(req.body?.note, 1000);
      await transfer.save({ transaction });
      return { transfer, units, added };
    });

    const full = await StockTransfer.findByPk(result.transfer.id, { include: includes });
    const names = await shopNamesFor([full]);
    const body = serialize(full, shopId, names);
    const details = { number: body.number, units: result.units, shortage: body.shortage, newProducts: result.added };
    await Promise.all([
      auditController.logAction(req.user.id, full.toShopId, 'TRANSFER_RECEIVED', 'STOCK_TRANSFER', full.id, details, req),
      auditController.logAction(req.user.id, full.fromShopId, 'TRANSFER_RECEIVED', 'STOCK_TRANSFER', full.id, details, req),
    ]);
    res.json({ transfer: body, newProducts: result.added });
  } catch (error) {
    sendErr(res, next, error);
  }
};

// POST /api/transfers/:id/cancel - before it is received: the stock goes
// back to the sending branch. The sending branch's admin or the owner.
exports.cancel = async (req, res, next) => {
  try {
    const shopId = req.user.shopId;
    const transfer = await sequelize.transaction(async (transaction) => {
      const t = await StockTransfer.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!t || (t.toShopId !== shopId && t.fromShopId !== shopId)) throw fail(404, 'Transfer not found.');
      const isOwner = Boolean(req.user.ownerOrgId) && req.user.ownerOrgId === t.organizationId;
      if (t.fromShopId !== shopId && !isOwner) throw fail(403, 'Only the sending branch or the owner can cancel a transfer.');
      if (t.status !== 'sent') throw fail(409, `This transfer was already ${t.status}.`);

      const items = await StockTransferItem.findAll({ where: { transferId: t.id }, transaction });
      const ids = items.map((i) => i.fromProductId).filter(Boolean);
      const products = ids.length
        ? await Product.findAll({ where: { id: { [Op.in]: ids }, shopId: t.fromShopId }, transaction, lock: transaction.LOCK.UPDATE })
        : [];
      for (const item of items) {
        const p = products.find((x) => x.id === item.fromProductId);
        if (!p) continue; // deleted since: nothing to put back into
        p.quantity = (Number(p.quantity) || 0) + item.quantity;
        await p.save({ transaction });
      }
      t.status = 'cancelled';
      t.cancelledAt = new Date();
      t.cancelledByUserId = req.user.id;
      await t.save({ transaction });
      return t;
    });
    const full = await StockTransfer.findByPk(transfer.id, { include: includes });
    const names = await shopNamesFor([full]);
    await Promise.all([
      auditController.logAction(req.user.id, full.fromShopId, 'TRANSFER_CANCELLED', 'STOCK_TRANSFER', full.id, { number: numberOf(full) }, req),
      auditController.logAction(req.user.id, full.toShopId, 'TRANSFER_CANCELLED', 'STOCK_TRANSFER', full.id, { number: numberOf(full) }, req),
    ]);
    res.json({ transfer: serialize(full, shopId, names) });
  } catch (error) {
    sendErr(res, next, error);
  }
};

exports.findMatch = findMatch;
