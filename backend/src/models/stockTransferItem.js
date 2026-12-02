const { DataTypes, Model } = require('sequelize');
const sequelize = require('../config/db');

// One product on a stock transfer. Name, SKU, category and prices are kept as
// they were when sent, so the receiving branch can add the product even if
// the sender later edits or deletes it.
class StockTransferItem extends Model {}

StockTransferItem.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    transferId: { type: DataTypes.INTEGER, allowNull: false },
    fromProductId: { type: DataTypes.INTEGER, allowNull: true },
    // The matching product in the receiving branch, once known.
    toProductId: { type: DataTypes.INTEGER, allowNull: true },
    name: { type: DataTypes.STRING, allowNull: false },
    sku: { type: DataTypes.STRING, allowNull: true },
    category: { type: DataTypes.STRING, allowNull: true },
    unitCost: { type: DataTypes.DECIMAL(12, 2), allowNull: false, defaultValue: 0 },
    sellPrice: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    wholesalePrice: { type: DataTypes.DECIMAL(12, 2), allowNull: true },
    lowStock: { type: DataTypes.INTEGER, allowNull: true },
    quantity: { type: DataTypes.INTEGER, allowNull: false },
    // What arrived; null until received. Less than quantity = shortage.
    receivedQuantity: { type: DataTypes.INTEGER, allowNull: true },
  },
  {
    sequelize,
    modelName: 'StockTransferItem',
    tableName: 'stock_transfer_items',
    timestamps: true,
    underscored: false,
  }
);

module.exports = StockTransferItem;
