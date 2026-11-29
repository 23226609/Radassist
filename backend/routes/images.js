// routes/images.js
const router = require('express').Router();
const c = require('../controllers/caseController');
const { authenticate } = require('../middleware/auth');

// Staff may open any film. A patient may open only a film on their own endorsed report (checked in streamImage).
router.get('/:id', authenticate, c.streamImage);

module.exports = router;
