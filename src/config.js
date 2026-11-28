module.exports = {
  PORT: parseInt(process.env.PORT || '4000', 10),
  REDIS_URL: process.env.REDIS_URL || 'redis://localhost:6379',
  RABBITMQ_URL: process.env.RABBITMQ_URL || 'amqp://flashuser:flashpass@localhost:5672',
  DATABASE_URL: process.env.DATABASE_URL || 'postgres://flashuser:flashpass@localhost:5432/flashsale',
  INITIAL_STOCK: parseInt(process.env.INITIAL_STOCK || '100', 10),
  MAX_ACTIVE_BUYERS: parseInt(process.env.MAX_ACTIVE_BUYERS || '500', 10),
  HOLD_TTL_SECONDS: parseInt(process.env.HOLD_TTL_SECONDS || '300', 10),
  NODE_ID: require('os').hostname(),
};
