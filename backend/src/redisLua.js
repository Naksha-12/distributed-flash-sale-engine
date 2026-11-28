const Redis = require('ioredis');
const config = require('./config');

const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

// 1. Atomic Inventory Reservation (Prevents duplicate holds per user & prevents negative stock)
const RESERVE_LUA = `
  local stockKey = KEYS[1]
  local holdsZset = KEYS[2]
  local holdUserPrefix = KEYS[3]
  local userHoldPrefix = KEYS[4]

  local userId = ARGV[1]
  local reservationId = ARGV[2]
  local expiresAt = tonumber(ARGV[3])

  local existingHold = redis.call('GET', userHoldPrefix .. userId)
  if existingHold then
    return {'ALREADY_RESERVED', existingHold}
  end

  local stock = tonumber(redis.call('GET', stockKey) or '0')
  if stock <= 0 then
    return {'SOLD_OUT', 0}
  end

  redis.call('DECR', stockKey)
  redis.call('ZADD', holdsZset, expiresAt, reservationId)
  redis.call('SET', holdUserPrefix .. reservationId, userId)
  redis.call('SET', userHoldPrefix .. userId, reservationId)

  return {'SUCCESS', reservationId, stock - 1}
`;

// 2. Atomic Expiration Reaper (Sweeps ZSET for holds older than `now` and restores stock)
const REAP_EXPIRED_LUA = `
  local stockKey = KEYS[1]
  local holdsZset = KEYS[2]
  local holdUserPrefix = KEYS[3]
  local userHoldPrefix = KEYS[4]
  local now = tonumber(ARGV[1])

  local expired = redis.call('ZRANGEBYSCORE', holdsZset, '-inf', now, 'LIMIT', 0, 250)
  local releasedCount = 0

  for _, resId in ipairs(expired) do
    local removed = redis.call('ZREM', holdsZset, resId)
    if removed == 1 then
      local userId = redis.call('GET', holdUserPrefix .. resId)
      redis.call('DEL', holdUserPrefix .. resId)
      if userId then
        redis.call('DEL', userHoldPrefix .. userId)
      end
      redis.call('INCR', stockKey)
      releasedCount = releasedCount + 1
    end
  end

  return releasedCount
`;

// 3. Atomic Checkout Confirmation (Removes active hold and increments confirmed sold counter)
const CONFIRM_ORDER_LUA = `
  local holdsZset = KEYS[1]
  local holdUserPrefix = KEYS[2]
  local userHoldPrefix = KEYS[3]
  local soldCountKey = KEYS[4]

  local reservationId = ARGV[1]
  local userId = ARGV[2]

  local owner = redis.call('GET', holdUserPrefix .. reservationId)
  if not owner or owner ~= userId then
    return 'EXPIRED_OR_INVALID'
  end

  local removed = redis.call('ZREM', holdsZset, reservationId)
  if removed == 0 then
    return 'EXPIRED_OR_INVALID'
  end

  redis.call('DEL', holdUserPrefix .. reservationId)
  redis.call('DEL', userHoldPrefix .. userId)
  redis.call('INCR', soldCountKey)

  return 'CONFIRMED'
`;

redis.defineCommand('reserveStock', { numberOfKeys: 4, lua: RESERVE_LUA });
redis.defineCommand('reapExpired', { numberOfKeys: 4, lua: REAP_EXPIRED_LUA });
redis.defineCommand('confirmOrder', { numberOfKeys: 4, lua: CONFIRM_ORDER_LUA });

module.exports = redis;
