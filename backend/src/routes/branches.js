const express = require('express');
const { authenticate } = require('../middleware/auth');
const branchController = require('../controllers/branchController');

const router = express.Router();

router.use(authenticate);
router.get('/', branchController.list);
router.get('/overview', branchController.overview);
router.get('/stock', branchController.stock);
router.post('/', branchController.create);
router.post('/switch', branchController.switchBranch);

module.exports = router;
