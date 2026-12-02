const express = require('express');
const { authenticate } = require('../middleware/auth');
const { authorize } = require('../middleware/roles');
const transferController = require('../controllers/transferController');

const router = express.Router();

// Branch admins see and receive transfers; only the owner sends them.
router.use(authenticate, authorize(['Admin']));
router.get('/', transferController.list);
router.get('/destinations', transferController.destinations);
router.get('/destinations/:shopId/products', transferController.destinationProducts);
router.post('/', transferController.create);
router.post('/:id/receive', transferController.receive);
router.post('/:id/cancel', transferController.cancel);

module.exports = router;
