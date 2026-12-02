const { DataTypes, Model } = require('sequelize');
const sequelize = require('../config/db');

// A business with several branches. Each branch is an ordinary shop with its
// own sales, stock, expenses, till and staff; the organization only groups
// them so the owner can move between branches and see them together.
//
// The owner has one login per branch (users.ownerOrgId = this id). Those
// logins share one password and two-step sign-in (utils/branches.js), and
// switching branch signs the owner in to their login in the other branch.
// Branch managers never get ownerOrgId, so they only ever see their branch.
class Organization extends Model {}

Organization.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
    },
    name: {
      type: DataTypes.STRING(120),
      allowNull: false,
    },
  },
  {
    sequelize,
    modelName: 'Organization',
    tableName: 'organizations',
    timestamps: true,
    underscored: false,
  }
);

module.exports = Organization;
