const { Pool } = require('pg');
const config = require('./config');

const pool = new Pool({
  connectionString: config.DATABASE_URL,
  max: 20,
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS orders (
      order_id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      reservation_id VARCHAR(64) UNIQUE NOT NULL,
      product_sku VARCHAR(64) NOT NULL,
      amount_cents INT NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'CONFIRMED',
      processed_by_node VARCHAR(64),
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

async function saveOrder(order) {
  await pool.query(
    `INSERT INTO orders (order_id, user_id, reservation_id, product_sku, amount_cents, status, processed_by_node)
     VALUES ($1, $2, $3, $4, $5, 'CONFIRMED', $6)
     ON CONFLICT (reservation_id) DO NOTHING`,
    [
      order.orderId,
      order.userId,
      order.reservationId,
      order.productSku,
      order.amountCents,
      order.processedByNode,
    ]
  );
}

async function getRecentOrders(limit = 15) {
  const res = await pool.query(
    `SELECT order_id, user_id, product_sku, amount_cents, processed_by_node, created_at
     FROM orders ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  return res.rows;
}

async function getTotalPersistedOrders() {
  const res = await pool.query(`SELECT COUNT(*)::int AS count FROM orders`);
  return res.rows[0].count;
}

async function truncateOrders() {
  await pool.query(`TRUNCATE TABLE orders`);
}

module.exports = {
  initDb,
  saveOrder,
  getRecentOrders,
  getTotalPersistedOrders,
  truncateOrders,
};
