const { DataTypes, Model } = require('sequelize');
const sequelize = require('../config/db');

// Goods moved from one branch of a business to another. Sending takes the
// stock out of the sending branch at once; receiving adds what actually
// arrived to the receiving branch. Cancelling before it is received puts the
// stock back.
class StockTransfer extends Model {}

StockTransfer.init(
  {
    id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
    organizationId: { type: DataTypes.INTEGER, allowNull: false },
    fromShopId: { type: DataTypes.INTEGER, allowNull: false },
    toShopId: { type: DataTypes.INTEGER, allowNull: false },
    // sent -> received, or sent -> cancelled
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: 'sent' },
    note: { type: DataTypes.TEXT, allowNull: true },
    receiveNote: { type: DataTypes.TEXT, allowNull: true },
    sentByUserId: { type: DataTypes.INTEGER, allowNull: true },
    receivedByUserId: { type: DataTypes.INTEGER, allowNull: true },
    cancelledByUserId: { type: DataTypes.INTEGER, allowNull: true },
    receivedAt: { type: DataTypes.DATE, allowNull: true },
    cancelledAt: { type: DataTypes.DATE, allowNull: true },
  },
  {
    sequelize,
    modelName: 'StockTransfer',
    tableName: 'stock_transfers',
    timestamps: true,
    underscored: false,
  }
);

module.exports = StockTransfer;
