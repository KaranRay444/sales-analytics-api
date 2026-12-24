// Shared row-insert logic for CSV uploads and the one-click sample load.

async function recordRejectedRow(client, batchId, rowNumber, row, message) {
  await client.query(
    `INSERT INTO import_errors (import_batch_id, row_number, raw_data, error_message)
     VALUES ($1, $2, $3, $4)`,
    [batchId, rowNumber, JSON.stringify(row), message]
  );
}

// Insert one validated row, creating the category, product and customer
// records on first sight. Runs inside a savepoint (see caller) so a
// failure rejects only this row instead of the whole file.
async function insertRow(client, batchId, row) {
  const category = await client.query(
    `INSERT INTO categories (name) VALUES ($1)
     ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [row.category || 'Uncategorized']
  );

  const product = await client.query(
    `INSERT INTO products (sku, name, category_id, unit_price)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (sku) DO UPDATE
       SET name = EXCLUDED.name, category_id = EXCLUDED.category_id,
           unit_price = EXCLUDED.unit_price, updated_at = NOW()
     RETURNING id`,
    [row.product_sku, row.product_name || row.product_sku, category.rows[0].id, row.unit_price]
  );

  const customer = await client.query(
    `INSERT INTO customers (external_customer_id, name, city, state)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (external_customer_id) DO UPDATE
       SET name = EXCLUDED.name, city = EXCLUDED.city, state = EXCLUDED.state
     RETURNING id`,
    [row.customer_id, row.customer_name || row.customer_id, row.city || null, row.state || null]
  );

  const order = await client.query(
    `INSERT INTO orders (external_order_id, customer_id, order_date, status, import_batch_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (external_order_id) DO UPDATE SET status = EXCLUDED.status
     RETURNING id`,
    [
      row.order_id,
      customer.rows[0].id,
      row.order_date,
      (row.status || 'completed').toLowerCase(),
      batchId,
    ]
  );

  await client.query(
    `INSERT INTO order_items (order_id, product_id, quantity, unit_price, discount_percent)
     VALUES ($1, $2, $3, $4, $5)`,
    [order.rows[0].id, product.rows[0].id, row.quantity, row.unit_price, row.discount_percent || 0]
  );
}

module.exports = { insertRow, recordRejectedRow };
