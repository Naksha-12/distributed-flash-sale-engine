const express = require('express');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const config = require('./config');
const redis = require('./redisLua');
const db = require('./db');
const rabbit = require('./rabbit');

const app = express();
app.use(cors());
app.use(express.json());

// ============================================================================
// DISTRIBUTED LEADER-ELECTED REAPER (Auto-releases unpaid carts after 5 mins)
// Uses Redis SET NX PX lock so only 1 replica sweeps at a time across the cluster
// ============================================================================
setInterval(async () => {
  try {
    const lockAcquired = await redis.set('flash:reaper_lock', config.NODE_ID, 'PX', 900, 'NX');
    if (!lockAcquired) return;

    const released = await redis.reapExpired(
      'flash:stock',
      'flash:holds',
      'flash:hold_user:',
      'flash:user_hold:',
      Date.now()
    );

    if (released > 0) {
      await redis.incrby('flash:reclaimed_count', released);
      console.log(`[Reaper @ ${config.NODE_ID}] Auto-released ${released} expired reservations.`);
    }
  } catch (err) {
    console.error('[Reaper Error]', err.message);
  }
}, 1000);

// ============================================================================
// API ROUTES
// ============================================================================

app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', node: config.NODE_ID });
});

// Reset Simulation State
app.post('/api/admin/reset', async (req, res) => {
  const stock = parseInt(req.body.stock || config.INITIAL_STOCK, 10);
  const keys = await redis.keys('flash:*');
  if (keys.length > 0) await redis.del(keys);

  await redis.set('flash:initial_stock', stock);
  await redis.set('flash:stock', stock);
  await redis.set('flash:sold_count', 0);
  await redis.set('flash:reclaimed_count', 0);
  await db.truncateOrders();

  res.json({ status: 'RESET_COMPLETE', initialStock: stock, node: config.NODE_ID });
});

// Live Cluster Telemetry
app.get('/api/status', async (req, res) => {
  const [
    initialStock,
    availableStock,
    soldCount,
    reclaimedCount,
    activeHolds,
    queueSize,
    persistedDbCount,
    recentOrders,
  ] = await Promise.all([
    redis.get('flash:initial_stock'),
    redis.get('flash:stock'),
    redis.get('flash:sold_count'),
    redis.get('flash:reclaimed_count'),
    redis.zcard('flash:holds'),
    redis.zcard('flash:queue'),
    db.getTotalPersistedOrders(),
    db.getRecentOrders(12),
  ]);

  res.json({
    servedByNode: config.NODE_ID,
    initialStock: parseInt(initialStock || config.INITIAL_STOCK, 10),
    availableStock: parseInt(availableStock || '0', 10),
    soldCount: parseInt(soldCount || '0', 10),
    reclaimedCount: parseInt(reclaimedCount || '0', 10),
    activeReservations: activeHolds,
    waitingRoomCount: queueSize,
    persistedDbCount,
    recentOrders,
  });
});

// Step 1: Virtual Waiting Room Entry
app.post('/api/queue/join', async (req, res) => {
  const userId = req.body.userId || uuidv4();
  const now = Date.now();

  await redis.zadd('flash:queue', 'NX', now, userId);
  const rank = await redis.zrank('flash:queue', userId);
  const admitted = rank < config.MAX_ACTIVE_BUYERS;

  res.json({
    userId,
    position: rank + 1,
    admitted,
    maxActiveBuyers: config.MAX_ACTIVE_BUYERS,
    servedByNode: config.NODE_ID,
  });
});

// Step 2: Atomic Stock Reservation (5-Minute Hold)
app.post('/api/reserve', async (req, res) => {
  const { userId, holdTtlMs } = req.body;
  if (!userId) return res.status(400).json({ error: 'userId is required' });

  const rank = await redis.zrank('flash:queue', userId);
  if (rank === null || rank >= config.MAX_ACTIVE_BUYERS) {
    return res.status(429).json({
      status: 'WAITING_ROOM_HOLD',
      position: rank !== null ? rank + 1 : null,
    });
  }

  const reservationId = uuidv4();
  const ttl = holdTtlMs ? parseInt(holdTtlMs, 10) : config.HOLD_TTL_SECONDS * 1000;
  const expiresAt = Date.now() + ttl;

  const result = await redis.reserveStock(
    'flash:stock',
    'flash:holds',
    'flash:hold_user:',
    'flash:user_hold:',
    userId,
    reservationId,
    expiresAt
  );

  if (result[0] === 'SOLD_OUT') {
    return res.status(409).json({ status: 'SOLD_OUT', servedByNode: config.NODE_ID });
  }

  if (result[0] === 'ALREADY_RESERVED') {
    const existingExp = await redis.zscore('flash:holds', result[1]);
    return res.json({
      status: 'RESERVED',
      reservationId: result[1],
      expiresAt: parseInt(existingExp, 10),
      servedByNode: config.NODE_ID,
    });
  }

  res.status(201).json({
    status: 'RESERVED',
    reservationId: result[1],
    remainingStock: result[2],
    expiresAt,
    servedByNode: config.NODE_ID,
  });
});

// Step 3: Payment Confirmation & Async RabbitMQ Order Dispatch
app.post('/api/checkout', async (req, res) => {
  const { userId, reservationId } = req.body;
  if (!userId || !reservationId) {
    return res.status(400).json({ error: 'userId and reservationId are required' });
  }

  const outcome = await redis.confirmOrder(
    'flash:holds',
    'flash:hold_user:',
    'flash:user_hold:',
    'flash:sold_count',
    reservationId,
    userId
  );

  if (outcome !== 'CONFIRMED') {
    return res.status(410).json({ status: 'RESERVATION_EXPIRED_OR_INVALID' });
  }

  // Free slot in waiting room so queued users advance
  await redis.zrem('flash:queue', userId);

  const orderPayload = {
    orderId: `ORD-${uuidv4().slice(0, 8).toUpperCase()}`,
    userId,
    reservationId,
    productSku: 'GPU-RTX5090-FE',
    amountCents: 199900,
    createdAt: new Date().toISOString(),
  };

  rabbit.publishOrder(orderPayload);

  res.json({
    status: 'ORDER_CONFIRMED',
    order: orderPayload,
    servedByNode: config.NODE_ID,
  });
});

// Boot Sequence
(async () => {
  await db.initDb();
  await rabbit.initRabbit();

  // Initialize stock only if not already initialized by another replica
  await redis.set('flash:initial_stock', config.INITIAL_STOCK, 'NX');
  await redis.set('flash:stock', config.INITIAL_STOCK, 'NX');
  await redis.set('flash:sold_count', 0, 'NX');
  await redis.set('flash:reclaimed_count', 0, 'NX');

  app.listen(config.PORT, () => {
    console.log(`[${config.NODE_ID}] Flash-Sale API listening on port ${config.PORT}`);
  });
})();
