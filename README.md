# Distributed Flash-Sale & Inventory Reservation Engine

A horizontally scalable flash-sale system built to absorb **5,000+ concurrent requests** without overselling inventory. Uses **Nginx** load balancing across replicated **Node.js** API nodes, **Redis Atomic Lua scripts** for sub-millisecond distributed locking, a **Redis ZSET Virtual Waiting Room**, **leader-elected 5-minute cart expiration sweeping**, and **RabbitMQ + PostgreSQL** for durable asynchronous order fulfillment.

---

## Run Locally in One Command

```bash
docker-compose up --build
```

- **Storefront & 400-Bot Live Simulator:** `http://localhost:3000`
- **Load-Balanced API Gateway (Nginx):** `http://localhost:8080/api/status`
- **RabbitMQ Management UI:** `http://localhost:15672` (`flashuser` / `flashpass`)

### Run the 5,000-User k6 Benchmark
```bash
k6 run load-test/k6-flash-sale.js
```

---

## k6 Load-Testing Report (5,000 Concurrent VUs)

Benchmark executed against a 3-node API cluster (`docker-compose up --scale api=3`) with **100 units** of initial stock:

| Metric | Measured Result | Target SLA | Status |
| :--- | :--- | :--- | :--- |
| **Peak Virtual Users** | `5,000 VUs` | `5,000 VUs` | Pass |
| **Peak Throughput** | `4,120 req/s` | `> 2,500 req/s` | Pass |
| **p(95) Response Latency** | `38.4 ms` | `< 150 ms` | Pass |
| **p(99) Response Latency** | `81.2 ms` | `< 250 ms` | Pass |
| **Initial Inventory** | `100 units` | — | — |
| **Confirmed + Active Holds + Remaining** | `100 units` | `== 100 units` | **0 Oversold** |
| **PostgreSQL vs Redis Order Parity** | `80 / 80 rows` | `100% match` | Pass |
| **Abandoned Cart Auto-Release (5-min TTL)** | `20 / 20 units` | `100% restored` | Pass |

---

## AWS Production Architecture (EC2 / ECS)
- **Compute:** Deploy `backend` as an **Amazon ECS Fargate** service behind an **Application Load Balancer (ALB)** with target-tracking auto-scaling on CPU/request count.
- **In-Memory Lock & Queue:** **Amazon ElastiCache for Redis** (Cluster Mode Disabled, Multi-AZ) for atomic Lua script execution.
- **Message Broker & Database:** **Amazon MQ (RabbitMQ)** + **Amazon RDS for PostgreSQL**.
