const express = require('express');
const multer = require('multer');
const { parseCsv } = require('../utils/csvValidator');
const { compareReports } = require('../utils/discrepancy');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.originalname.toLowerCase().endsWith('.csv')) {
      const err = new Error('Only .csv files are accepted');
      err.statusCode = 400;
      return cb(err);
    }
    return cb(null, true);
  },
});

// POST /api/discrepancy/check — multipart form-data with two CSV files,
// fields "reportA" and "reportB". Nothing is stored; the two reports
// are compared in memory and the mismatches are returned with likely
// reasons. The reports may use different column names and different
// granularity (for example raw-material-wise vs restaurant-wise).
router.post(
  '/check',
  upload.fields([
    { name: 'reportA', maxCount: 1 },
    { name: 'reportB', maxCount: 1 },
  ]),
  (req, res, next) => {
    const fileA = req.files?.reportA?.[0];
    const fileB = req.files?.reportB?.[0];
    if (!fileA || !fileB) {
      return res.status(400).json({
        error: 'Send two CSV files: one in the "reportA" field and one in the "reportB" field.',
      });
    }

    try {
      const parsedA = parseCsv(fileA.buffer.toString('utf8'));
      const parsedB = parseCsv(fileB.buffer.toString('utf8'));
      if (parsedA.rows.length === 0) {
        return res.status(400).json({ error: 'Report A contains no data rows.' });
      }
      if (parsedB.rows.length === 0) {
        return res.status(400).json({ error: 'Report B contains no data rows.' });
      }

      const result = compareReports(parsedA, parsedB);
      return res.json({
        fileA: fileA.originalname,
        fileB: fileB.originalname,
        ...result,
      });
    } catch (err) {
      return next(err);
    }
  }
);

module.exports = router;
