const express = require('express');
const { authenticate } = require('../middleware/auth');
const branchController = require('../controllers/branchController');

const router = express.Router();

router.use(authenticate);
router.get('/', branchController.list);
router.get('/overview', branchController.overview);
router.post('/switch', branchController.switchBranch);

module.exports = router;
