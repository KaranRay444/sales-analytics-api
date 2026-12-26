const express = require('express');
const openApiSpec = require('../openapi');

const router = express.Router();

// GET /api/openapi.json — machine-readable OpenAPI description.
router.get('/openapi.json', (req, res) => {
  res.json(openApiSpec);
});

// GET /api/docs — Swagger UI rendering the description above. The UI
// assets load from the jsDelivr CDN; the spec itself is served locally,
// so the page always describes this deployment.
router.get('/docs', (req, res) => {
  res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Sales Analytics API — API documentation</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css">
  <style>
    body { margin: 0; font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
    .topbar { display: none; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({
      url: '/api/openapi.json',
      dom_id: '#swagger-ui',
      deepLinking: true,
      presets: [SwaggerUIBundle.presets.apis],
    });
  </script>
</body>
</html>
`);
});

module.exports = router;
