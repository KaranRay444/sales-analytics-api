const express = require('express');
const multer = require('multer');
const { parseCsv } = require('../utils/csvValidator');
const { compareReports } = require('../utils/discrepancy');
const { aiMapColumns } = require('../utils/aiColumnMapping');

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
//
// Column names are auto-detected: when GEMINI_API_KEY is set, Gemini
// maps each header to a role first (only headers + up to 5 sample
// rows per file are sent); any AI failure falls back silently to the
// built-in alias detection. The response mapping carries the source
// ("ai" or "alias") and the detected columns per file.
router.post(
  '/check',
  upload.fields([
    { name: 'reportA', maxCount: 1 },
    { name: 'reportB', maxCount: 1 },
  ]),
  async (req, res, next) => {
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

      // AI column detection first when a key is configured;
      // aiMapColumns resolves to null on any failure, in which case
      // compareReports uses the built-in alias detection.
      const aiMappings = process.env.GEMINI_API_KEY
        ? await aiMapColumns(parsedA, parsedB)
        : null;
      const result = compareReports(
        parsedA,
        parsedB,
        aiMappings ? { mappings: { ...aiMappings, source: 'ai' } } : {}
      );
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
