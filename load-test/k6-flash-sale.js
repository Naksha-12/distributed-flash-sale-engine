import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

const BASE_URL = __ENV.API_URL || 'http://localhost:8080/api';
const INITIAL_STOCK = 100;

const reservationsCreated = new Counter('flash_reservations_created');
const soldOutRejections = new Counter('flash_sold_out_rejections');
const waitingRoomQueued = new Counter('flash_waiting_room_queued');
const ordersConfirmed = new Counter('flash_orders_confirmed');

export const options = {
  scenarios: {
    prime_day_surge: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '5s', target: 1500 },
        { duration: '15s', target: 5000 }, // 5,000+ concurrent virtual users
        { duration: '5s', target: 0 },
      ],
      gracefulRampDown: '5s',
    },
  },
  thresholds: {
    http_req_duration: ['p(95)<150'],
  },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/admin/reset`,
    JSON.stringify({ stock: INITIAL_STOCK }),
    { headers: { 'Content-Type': 'application/json' } }
  );
  check(res, { 'Reset succeeded': (r) => r.status === 200 });
}

export default function () {
  const userId = `k6-vu-${__VU}-iter-${__ITER}`;
  const headers = { 'Content-Type': 'application/json' };

  // 1. Join Virtual Waiting Room
  const qRes = http.post(`${BASE_URL}/queue/join`, JSON.stringify({ userId }), { headers });
  if (qRes.status !== 200) return;

  if (!qRes.json('admitted')) {
    waitingRoomQueued.add(1);
    return;
  }

  // 2. Attempt Atomic Inventory Reservation
  const rRes = http.post(`${BASE_URL}/reserve`, JSON.stringify({ userId }), { headers });

  if (rRes.status === 201) {
    reservationsCreated.add(1);
    const reservationId = rRes.json('reservationId');

    // 80% complete checkout; 20% abandon cart (will auto-release after 5 mins)
    if (Math.random() < 0.8) {
      sleep(0.15);
      const cRes = http.post(
        `${BASE_URL}/checkout`,
        JSON.stringify({ userId, reservationId }),
        { headers }
      );
      if (cRes.status === 200) {
        ordersConfirmed.add(1);
      }
    }
  } else if (rRes.status === 409) {
    soldOutRejections.add(1);
  }
}

export function teardown() {
  sleep(2); // Allow RabbitMQ workers to finish draining final messages
  const statusRes = http.get(`${BASE_URL}/status`);
  const data = statusRes.json();

  const accounted = data.availableStock + data.activeReservations + data.soldCount;

  console.log('\n================ ZERO-OVERSELL AUDIT REPORT ================');
  console.log(`Initial Stock         : ${data.initialStock}`);
  console.log(`Available Stock       : ${data.availableStock}`);
  console.log(`Active 5-Min Holds    : ${data.activeReservations}`);
  console.log(`Confirmed Sold (Redis): ${data.soldCount}`);
  console.log(`Persisted Orders (PG) : ${data.persistedDbCount}`);
  console.log(`Total Accounted       : ${accounted}`);
  console.log('============================================================\n');

  check(data, {
    'INVARIANT: Available + Holds + Sold === Initial Stock': () => accounted === INITIAL_STOCK,
    'INVARIANT: Stock Never Negative': () => data.availableStock >= 0,
    'INVARIANT: PostgreSQL Matches Redis Sold Count': () => data.persistedDbCount === data.soldCount,
  });
}
