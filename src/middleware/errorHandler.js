const multer = require('multer');

// Central error handler. Known client errors get a clear message;
// anything unexpected is logged server-side and answered with a
// generic 500 so internals never leak into the response.
function errorHandler(err, req, res, next) {
  if (err.statusCode) {
    return res.status(err.statusCode).json({ error: err.message });
  }

  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'File is too large. Maximum upload size is 5 MB.'
        : `Upload error: ${err.message}`;
    return res.status(400).json({ error: message });
  }

  console.error(err);
  return res.status(500).json({ error: 'Internal server error' });
}

module.exports = errorHandler;
