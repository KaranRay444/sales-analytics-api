'use strict';

// OpenAPI 3.0 description of the HTTP API, served at /api/openapi.json
// and rendered by the Swagger UI page at /api/docs. Kept as plain data
// so the description has no runtime dependency and can be checked in
// tests against the routes the app actually mounts.

const errorResponse = {
  description: 'Error',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/Error' },
    },
  },
};

const dateRangeParameters = [
  {
    name: 'from',
    in: 'query',
    description: 'Start of the date range (inclusive). Defaults to the earliest data.',
    schema: { type: 'string', format: 'date', example: '2026-10-01' },
  },
  {
    name: 'to',
    in: 'query',
    description: 'End of the date range (inclusive). Defaults to the latest data.',
    schema: { type: 'string', format: 'date', example: '2026-10-31' },
  },
];

const jsonOk = (schema, description = 'OK') => ({
  description,
  content: { 'application/json': { schema } },
});

const csvOk = {
  description: 'CSV file download',
  content: { 'text/csv': { schema: { type: 'string' } } },
};

const fileField = (description) => ({
  type: 'string',
  format: 'binary',
  description,
});

const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Sales Analytics API',
    version: '1.0.0',
    description:
      'Imports sales data from CSV files into PostgreSQL with row-level ' +
      'validation, and serves analytics, discrepancy-checking and ' +
      'dataset endpoints. Uploads and import history require sign-in; ' +
      'report endpoints are public.',
    license: { name: 'MIT' },
  },
  servers: [{ url: '/', description: 'This server' }],
  tags: [
    { name: 'System' },
    { name: 'Auth' },
    { name: 'Imports' },
    { name: 'Reports' },
    { name: 'Datasets' },
    { name: 'Tools' },
  ],
  paths: {
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Service and database status',
        responses: {
          200: jsonOk({
            type: 'object',
            properties: {
              status: { type: 'string', example: 'ok' },
              database: { type: 'string', example: 'connected' },
            },
          }),
          503: jsonOk({
            type: 'object',
            properties: {
              status: { type: 'string', example: 'error' },
              database: { type: 'string', example: 'not connected' },
            },
          }, 'Database not connected'),
        },
      },
    },
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Create an account',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Credentials' },
            },
          },
        },
        responses: {
          201: jsonOk({ $ref: '#/components/schemas/AuthResult' }, 'Account created'),
          400: errorResponse,
          409: errorResponse,
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Sign in with email and password',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/Credentials' },
            },
          },
        },
        responses: {
          200: jsonOk({ $ref: '#/components/schemas/AuthResult' }),
          400: errorResponse,
          401: errorResponse,
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'The signed-in user',
        security: [{ bearerAuth: [] }],
        responses: {
          200: jsonOk({
            type: 'object',
            properties: { user: { $ref: '#/components/schemas/User' } },
          }),
          401: errorResponse,
        },
      },
    },
    '/api/auth/status': {
      get: {
        tags: ['Auth'],
        summary: 'Sign-in state and which sign-in methods are configured',
        responses: { 200: jsonOk({ type: 'object', additionalProperties: true }) },
      },
    },
    '/api/upload': {
      post: {
        tags: ['Imports'],
        summary: 'Upload a sales CSV file',
        description:
          'Column names are matched flexibly (aliases such as "Bill No", ' +
          '"Qty" and "Rate" map to the canonical fields) and unambiguous ' +
          'columns are inferred from their values. When a required field ' +
          'cannot be matched, the response has code ' +
          '"column_mapping_required" with the file headers and the ' +
          'suggested mapping; resubmit with a "mapping" form field ' +
          '(JSON: canonical field to column name). Valid rows are ' +
          'imported; invalid or duplicate rows are stored with the ' +
          'rejection reason.',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: fileField('Sales CSV file, max 5 MB.'),
                  mapping: {
                    type: 'string',
                    description: 'Optional JSON column mapping, canonical field to file column name.',
                  },
                },
              },
            },
          },
        },
        responses: {
          201: jsonOk({ $ref: '#/components/schemas/ImportResult' }, 'Import finished'),
          400: errorResponse,
          401: errorResponse,
        },
      },
    },
    '/api/imports': {
      get: {
        tags: ['Imports'],
        summary: "The signed-in user's most recent upload batches",
        security: [{ bearerAuth: [] }],
        responses: {
          200: jsonOk({ type: 'array', items: { $ref: '#/components/schemas/ImportBatch' } }),
          401: errorResponse,
        },
      },
    },
    '/api/imports/{id}/errors': {
      get: {
        tags: ['Imports'],
        summary: 'Rejected rows of one of your batches, with reasons',
        security: [{ bearerAuth: [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        responses: {
          200: jsonOk({
            type: 'object',
            properties: {
              batch_id: { type: 'integer' },
              errors: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    row_number: { type: 'integer' },
                    raw_data: { type: 'string' },
                    error_message: { type: 'string' },
                  },
                },
              },
            },
          }),
          400: errorResponse,
          401: errorResponse,
          404: errorResponse,
        },
      },
    },
    '/api/summary': {
      get: {
        tags: ['Reports'],
        summary: 'Total revenue, orders, units sold and average order value',
        parameters: dateRangeParameters,
        responses: {
          200: jsonOk({
            type: 'object',
            properties: {
              total_revenue: { type: 'number' },
              total_orders: { type: 'integer' },
              total_units: { type: 'integer' },
              avg_order_value: { type: 'number' },
            },
          }),
          400: errorResponse,
        },
      },
    },
    '/api/trend': {
      get: {
        tags: ['Reports'],
        summary: 'Revenue and order count grouped by month',
        parameters: dateRangeParameters,
        responses: {
          200: jsonOk({
            type: 'array',
            items: {
              type: 'object',
              properties: {
                month: { type: 'string', format: 'date' },
                revenue: { type: 'number' },
                orders: { type: 'integer' },
              },
            },
          }),
          400: errorResponse,
        },
      },
    },
    '/api/top-products': {
      get: {
        tags: ['Reports'],
        summary: 'Products ranked by revenue',
        parameters: [
          ...dateRangeParameters,
          {
            name: 'limit',
            in: 'query',
            description: 'How many products to return (1 to 50, default 5).',
            schema: { type: 'integer', minimum: 1, maximum: 50, default: 5 },
          },
        ],
        responses: {
          200: jsonOk({ type: 'array', items: { type: 'object', additionalProperties: true } }),
          400: errorResponse,
        },
      },
    },
    '/api/category-revenue': {
      get: {
        tags: ['Reports'],
        summary: 'Revenue and order count per category',
        parameters: dateRangeParameters,
        responses: {
          200: jsonOk({ type: 'array', items: { type: 'object', additionalProperties: true } }),
          400: errorResponse,
        },
      },
    },
    '/api/orders': {
      get: {
        tags: ['Reports'],
        summary: 'Paginated order line items, newest first',
        parameters: [
          ...dateRangeParameters,
          { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, default: 1 } },
          {
            name: 'limit',
            in: 'query',
            description: 'Rows per page (1 to 100, default 20).',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
          },
        ],
        responses: {
          200: jsonOk({
            type: 'object',
            properties: {
              page: { type: 'integer' },
              limit: { type: 'integer' },
              total: { type: 'integer' },
              total_pages: { type: 'integer' },
              data: { type: 'array', items: { type: 'object', additionalProperties: true } },
            },
          }),
          400: errorResponse,
        },
      },
    },
    '/api/daily': {
      get: {
        tags: ['Reports'],
        summary: 'Revenue and order count per day',
        parameters: dateRangeParameters,
        responses: {
          200: jsonOk({
            type: 'array',
            items: {
              type: 'object',
              properties: {
                date: { type: 'string', format: 'date' },
                revenue: { type: 'number' },
                orders: { type: 'integer' },
              },
            },
          }),
          400: errorResponse,
        },
      },
    },
    '/api/insights': {
      get: {
        tags: ['Reports'],
        summary: 'Plain-language insight cards and anomaly list',
        parameters: dateRangeParameters,
        responses: {
          200: jsonOk({ type: 'object', additionalProperties: true }),
          400: errorResponse,
        },
      },
    },
    '/api/export/orders.csv': {
      get: {
        tags: ['Reports'],
        summary: 'Order line items as a CSV download',
        parameters: dateRangeParameters,
        responses: { 200: csvOk, 400: errorResponse },
      },
    },
    '/api/export/top-products.csv': {
      get: {
        tags: ['Reports'],
        summary: 'Top products as a CSV download',
        parameters: dateRangeParameters,
        responses: { 200: csvOk, 400: errorResponse },
      },
    },
    '/api/export/daily.csv': {
      get: {
        tags: ['Reports'],
        summary: 'Daily revenue as a CSV download',
        parameters: dateRangeParameters,
        responses: { 200: csvOk, 400: errorResponse },
      },
    },
    '/api/discrepancy/check': {
      post: {
        tags: ['Tools'],
        summary: 'Compare two reports and list mismatches with likely reasons',
        description:
          'Both files may be CSV or Excel and may use different column ' +
          'names and granularity; every column is kept. Nothing is stored.',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['reportA', 'reportB'],
                properties: {
                  reportA: fileField('First report (.csv, .xlsx or .xls, max 5 MB).'),
                  reportB: fileField('Second report (.csv, .xlsx or .xls, max 5 MB).'),
                },
              },
            },
          },
        },
        responses: {
          200: jsonOk({ type: 'object', additionalProperties: true }),
          400: errorResponse,
        },
      },
    },
    '/api/datasets/upload': {
      post: {
        tags: ['Datasets'],
        summary: 'Save any CSV or Excel file as a dataset with all columns',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: {
                type: 'object',
                required: ['file'],
                properties: {
                  file: fileField('CSV or Excel file, max 5 MB, 10,000 rows, 200 columns.'),
                },
              },
            },
          },
        },
        responses: {
          201: jsonOk({ type: 'object', additionalProperties: true }, 'Dataset saved'),
          400: errorResponse,
          401: errorResponse,
        },
      },
    },
    '/api/datasets': {
      get: {
        tags: ['Datasets'],
        summary: 'Recent datasets with column names, types and row counts',
        responses: { 200: jsonOk({ type: 'array', items: { type: 'object', additionalProperties: true } }) },
      },
    },
    '/api/datasets/{id}': {
      get: {
        tags: ['Datasets'],
        summary: 'One dataset: columns plus a preview of the first 100 rows',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        responses: {
          200: jsonOk({ type: 'object', additionalProperties: true }),
          404: errorResponse,
        },
      },
    },
    '/api/datasets/{id}/export.csv': {
      get: {
        tags: ['Datasets'],
        summary: 'Download a dataset as CSV',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
        ],
        responses: { 200: csvOk, 404: errorResponse },
      },
    },
    '/api/sample/status': {
      get: {
        tags: ['Tools'],
        summary: 'Whether the built-in sample data is loaded',
        responses: { 200: jsonOk({ type: 'object', additionalProperties: true }) },
      },
    },
    '/api/sample/load': {
      post: {
        tags: ['Tools'],
        summary: 'Load the built-in 90-day sample data',
        responses: { 201: jsonOk({ type: 'object', additionalProperties: true }) },
      },
    },
    '/api/ask/status': {
      get: {
        tags: ['Tools'],
        summary: 'Whether AI answers are configured, or built-in rules are used',
        responses: { 200: jsonOk({ type: 'object', additionalProperties: true }) },
      },
    },
    '/api/ask': {
      post: {
        tags: ['Tools'],
        summary: 'Ask a question about the imported data in plain language',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['question'],
                properties: {
                  question: { type: 'string', maxLength: 500, example: 'Which product sold the most?' },
                },
              },
            },
          },
        },
        responses: {
          200: jsonOk({
            type: 'object',
            properties: {
              answer: { type: 'string' },
              source: { type: 'string', enum: ['ai', 'rules'] },
              aiConfigured: { type: 'boolean' },
            },
          }),
          400: errorResponse,
        },
      },
    },
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Token returned by /api/auth/register or /api/auth/login.',
      },
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string' },
          code: { type: 'string', description: 'Machine-readable code, when one applies.' },
        },
      },
      Credentials: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email' },
          password: { type: 'string', format: 'password', minLength: 8 },
          name: { type: 'string', description: 'Display name (register only).' },
        },
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          email: { type: 'string', format: 'email' },
          name: { type: 'string' },
          avatar_url: { type: 'string', nullable: true },
        },
      },
      AuthResult: {
        type: 'object',
        properties: {
          token: { type: 'string' },
          user: { $ref: '#/components/schemas/User' },
        },
      },
      ImportResult: {
        type: 'object',
        properties: {
          batch_id: { type: 'integer' },
          file_name: { type: 'string' },
          total_rows: { type: 'integer' },
          inserted_rows: { type: 'integer' },
          rejected_rows: { type: 'integer' },
          inferred_fields: {
            type: 'array',
            items: { type: 'string' },
            description: 'Fields whose column was inferred from its values.',
          },
        },
      },
      ImportBatch: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          file_name: { type: 'string' },
          total_rows: { type: 'integer' },
          inserted_rows: { type: 'integer' },
          rejected_rows: { type: 'integer' },
          status: { type: 'string' },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
};

module.exports = openApiSpec;
