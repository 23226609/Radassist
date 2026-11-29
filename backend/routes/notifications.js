const router = require('express').Router();
const c = require('../controllers/notificationController');
const { authenticate } = require('../middleware/auth');

router.use(authenticate);
router.get('/', c.list);
router.post('/read-all', c.readAll);
router.post('/:id/read', c.readOne);

module.exports = router;
