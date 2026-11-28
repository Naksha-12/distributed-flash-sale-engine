import React, { useState, useEffect } from 'react';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080/api';

export default function App() {
  const [userId] = useState(() => `shopper-${Math.random().toString(36).substring(2, 8)}`);
  const [metrics, setMetrics] = useState({
    initialStock: 100,
    availableStock: 100,
    soldCount: 0,
    reclaimedCount: 0,
    activeReservations: 0,
    waitingRoomCount: 0,
    persistedDbCount: 0,
    servedByNode: '-',
    recentOrders: [],
  });

  const [queueInfo, setQueueInfo] = useState(null);
  const [reservation, setReservation] = useState(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [confirmedOrder, setConfirmedOrder] = useState(null);
  const [logs, setLogs] = useState([]);
  const [simRunning, setSimRunning] = useState(false);

  const addLog = (msg) => {
    setLogs((prev) => [`[${new Date().toLocaleTimeString()}] ${msg}`, ...prev.slice(0, 19)]);
  };

  // Poll cluster telemetry
  useEffect(() => {
    const fetchStatus = async () => {
      try {
        const res = await fetch(`${API_URL}/status`);
        if (res.ok) setMetrics(await res.json());
      } catch (_) {}
    };
    fetchStatus();
    const id = setInterval(fetchStatus, 750);
    return () => clearInterval(id);
  }, []);

  // Countdown timer for active cart reservation
  useEffect(() => {
    if (!reservation?.expiresAt) return;
    const id = setInterval(() => {
      const rem = Math.max(0, Math.ceil((reservation.expiresAt - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem === 0) {
        addLog('⏰ Reservation expired! Reaper returned stock to Redis.');
        setReservation(null);
      }
    }, 250);
    return () => clearInterval(id);
  }, [reservation]);

  const handleJoinQueue = async () => {
    const res = await fetch(`${API_URL}/queue/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
    });
    const data = await res.json();
    setQueueInfo(data);
    addLog(`Joined waiting room at position #${data.position} (Node: ${data.servedByNode})`);
  };

  const handleReserve = async (customTtlMs = null) => {
    const res = await fetch(`${API_URL}/reserve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, holdTtlMs: customTtlMs }),
    });
    const data = await res.json();
    if (res.ok && data.status === 'RESERVED') {
      setReservation(data);
      addLog(`🔒 Reserved unit! ID: ${data.reservationId.slice(0, 8)}...`);
    } else {
      addLog(`❌ Reserve failed: ${data.status}`);
    }
  };

  const handleCheckout = async () => {
    const res = await fetch(`${API_URL}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, reservationId: reservation.reservationId }),
    });
    const data = await res.json();
    if (res.ok) {
      setConfirmedOrder(data.order);
      setReservation(null);
      addLog(`✅ Order ${data.order.orderId} dispatched to RabbitMQ!`);
    } else {
      addLog(`❌ Checkout failed: ${data.status}`);
      setReservation(null);
    }
  };

  const handleReset = async (stock = 100) => {
    await fetch(`${API_URL}/admin/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stock }),
    });
    setQueueInfo(null);
    setReservation(null);
    setConfirmedOrder(null);
    setLogs([]);
    addLog(`🔄 Cluster reset to ${stock} units.`);
  };

  // Fires 400 concurrent requests across the 3 Nginx-balanced API nodes
  const launchChaosSpike = async () => {
    if (simRunning) return;
    setSimRunning(true);
    addLog('🔥 Launching 400 concurrent shoppers across 3 API nodes...');

    let reserved = 0;
    let paid = 0;
    let rejected = 0;

    const requests = Array.from({ length: 400 }).map(async (_, i) => {
      const botId = `bot-${Date.now()}-${i}`;
      const qRes = await fetch(`${API_URL}/queue/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: botId }),
      });
      const qData = await qRes.json();
      if (!qData.admitted) {
        rejected++;
        return;
      }

      // 12-second TTL on abandoned carts so you can watch the Reaper reclaim them live
      const rRes = await fetch(`${API_URL}/reserve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: botId, holdTtlMs: 12000 }),
      });

      if (rRes.status === 201) {
        reserved++;
        const rData = await rRes.json();
        // 75% pay immediately; 25% abandon cart to demonstrate auto-release
        if (Math.random() < 0.75) {
          const cRes = await fetch(`${API_URL}/checkout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ userId: botId, reservationId: rData.reservationId }),
          });
          if (cRes.ok) paid++;
        }
      } else {
        rejected++;
      }
    });

    await Promise.all(requests);
    addLog(
      `🏁 Spike Done: ${reserved} Reserved | ${paid} Paid | ${
        reserved - paid
      } Abandoned (reclaiming in 12s) | ${rejected} Blocked/SoldOut`
    );
    setSimRunning(false);
  };

  const accountedTotal =
    metrics.availableStock + metrics.activeReservations + metrics.soldCount;
  const invariantValid = accountedTotal === metrics.initialStock;

  return (
    <div style={styles.page}>
      <div style={styles.container}>
        {/* Header */}
        <header style={styles.header}>
          <div>
            <h1 style={styles.title}>⚡ Distributed Flash-Sale & Inventory Engine</h1>
            <p style={styles.subtitle}>
              Nginx Load Balancer → 3x Node.js APIs → Redis Atomic Lua → RabbitMQ → PostgreSQL
            </p>
          </div>
          <div style={{ display: 'flex', gap: 10 }}>
            <button onClick={() => handleReset(100)} style={styles.btn('#334155')}>
              Reset (100 Stock)
            </button>
            <button
              onClick={launchChaosSpike}
              disabled={simRunning}
              style={styles.btn(simRunning ? '#64748b' : '#e11d48')}
            >
              {simRunning ? 'Simulating...' : '🔥 Fire 400-Bot Spike'}
            </button>
          </div>
        </header>

        {/* Zero-Oversell Invariant Banner */}
        <div
          style={{
            ...styles.banner,
            background: invariantValid ? '#052e16' : '#450a0a',
            borderColor: invariantValid ? '#16a34a' : '#dc2626',
          }}
        >
          <span>
            <strong>Stock Conservation Invariant:</strong> Available ({metrics.availableStock}) +
            Active Holds ({metrics.activeReservations}) + Sold ({metrics.soldCount}) ={' '}
            <strong>{accountedTotal}</strong> / {metrics.initialStock} Initial
          </span>
          <span style={{ fontWeight: 'bold', color: invariantValid ? '#4ade80' : '#f87171' }}>
            {invariantValid ? '✅ ZERO OVERSELLING VERIFIED' : '⚠️ INVARIANT MISMATCH'}
          </span>
        </div>

        {/* Metrics Grid */}
        <div style={styles.grid4}>
          <MetricCard label="Available Stock" value={metrics.availableStock} accent="#22c55e" />
          <MetricCard label="Active 5-Min Holds" value={metrics.activeReservations} accent="#f59e0b" />
          <MetricCard
            label="Sold (Redis / Postgres)"
            value={`${metrics.soldCount} / ${metrics.persistedDbCount}`}
            accent="#38bdf8"
          />
          <MetricCard
            label="Auto-Reclaimed Carts"
            value={metrics.reclaimedCount}
            accent="#a855f7"
          />
        </div>

        {/* Main Columns */}
        <div style={styles.grid2}>
          {/* Shopper Checkout Flow */}
          <div style={styles.card}>
            <div style={styles.badge}>LIGHTNING DEAL • LIMIT 1 PER USER</div>
            <h2 style={{ margin: '12px 0 4px' }}>NVIDIA RTX 5090 Founders Edition</h2>
            <p style={{ color: '#94a3b8', margin: '0 0 16px', fontSize: 14 }}>
              $1,999.00 • Your ID: <code>{userId}</code> • Gateway Node:{' '}
              <code>{metrics.servedByNode}</code>
            </p>

            {!queueInfo && (
              <button onClick={handleJoinQueue} style={styles.btn('#2563eb', true)}>
                1. Enter Virtual Waiting Room
              </button>
            )}

            {queueInfo && !reservation && !confirmedOrder && (
              <div style={styles.subBox}>
                <p style={{ margin: '0 0 12px' }}>
                  Queue Rank: <strong>#{queueInfo.position}</strong> / {queueInfo.maxActiveBuyers}{' '}
                  ({queueInfo.admitted ? '✅ Admitted' : '⏳ Queued'})
                </p>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button onClick={() => handleReserve()} style={styles.btn('#16a34a', true)}>
                    2. Reserve (5-Min Lock)
                  </button>
                  <button onClick={() => handleReserve(10000)} style={styles.btn('#d97706')}>
                    Test 10s Expiry
                  </button>
                </div>
              </div>
            )}

            {reservation && (
              <div style={{ ...styles.subBox, borderColor: '#f59e0b', background: '#271705' }}>
                <div style={{ color: '#fbbf24', fontWeight: 'bold', fontSize: 16 }}>
                  🔒 Inventory Locked for You
                </div>
                <div style={{ fontSize: 13, color: '#cbd5e1', margin: '6px 0' }}>
                  Reservation: <code>{reservation.reservationId}</code>
                </div>
                <div style={{ fontSize: 24, fontWeight: 'bold', margin: '8px 0' }}>
                  Time Remaining: {Math.floor(secondsLeft / 60)}:
                  {String(secondsLeft % 60).padStart(2, '0')}
                </div>
                <button onClick={handleCheckout} style={styles.btn('#22c55e', true)}>
                  3. Pay & Confirm Order
                </button>
              </div>
            )}

            {confirmedOrder && (
              <div style={{ ...styles.subBox, borderColor: '#22c55e', background: '#052e16' }}>
                <div style={{ color: '#4ade80', fontWeight: 'bold', fontSize: 16 }}>
                  🎉 Order Persisted to PostgreSQL!
                </div>
                <p style={{ margin: '8px 0 0', fontSize: 14 }}>
                  Order ID: <strong>{confirmedOrder.orderId}</strong>
                </p>
              </div>
            )}

            <h3 style={{ marginTop: 24, fontSize: 15 }}>Live Cluster Event Log</h3>
            <div style={styles.logBox}>
              {logs.length === 0 ? (
                <span style={{ color: '#64748b' }}>Waiting for events...</span>
              ) : (
                logs.map((l, idx) => <div key={idx}>{l}</div>)
              )}
            </div>
          </div>

          {/* PostgreSQL Durable Orders Feed */}
          <div style={styles.card}>
            <h3 style={{ marginTop: 0 }}>Confirmed Orders (PostgreSQL + RabbitMQ Workers)</h3>
            <div style={{ overflowX: 'auto' }}>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>Order ID</th>
                    <th style={styles.th}>Buyer</th>
                    <th style={styles.th}>Worker Node</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.recentOrders.length === 0 ? (
                    <tr>
                      <td colSpan="3" style={{ ...styles.td, color: '#64748b', textAlign: 'center' }}>
                        No orders persisted yet
                      </td>
                    </tr>
                  ) : (
                    metrics.recentOrders.map((o) => (
                      <tr key={o.order_id}>
                        <td style={{ ...styles.td, color: '#38bdf8', fontWeight: 'bold' }}>
                          {o.order_id}
                        </td>
                        <td style={styles.td}>{o.user_id}</td>
                        <td style={styles.td}>
                          <code>{o.processed_by_node}</code>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function MetricCard({ label, value, accent }) {
  return (
    <div style={{ ...styles.card, borderTop: `4px solid ${accent}`, padding: 16 }}>
      <div style={{ fontSize: 13, color: '#94a3b8' }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 'bold', marginTop: 6 }}>{value}</div>
    </div>
  );
}

const styles = {
  page: {
    minHeight: '100vh',
    background: '#090d16',
    color: '#f8fafc',
    fontFamily: 'system-ui, -apple-system, sans-serif',
    padding: 24,
  },
  container: { maxWidth: 1120, margin: '0 auto' },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 16,
    paddingBottom: 16,
    borderBottom: '1px solid #1e293b',
  },
  title: { margin: 0, fontSize: 24 },
  subtitle: { margin: '4px 0 0', color: '#94a3b8', fontSize: 14 },
  banner: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: '12px 16px',
    borderRadius: 10,
    border: '1px solid',
    marginTop: 18,
    fontSize: 14,
  },
  grid4: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
    gap: 16,
    marginTop: 18,
  },
  grid2: {
    display: 'grid',
    gridTemplateColumns: '1.1fr 1fr',
    gap: 20,
    marginTop: 20,
  },
  card: {
    background: '#111827',
    border: '1px solid #1f2937',
    borderRadius: 12,
    padding: 20,
  },
  badge: {
    display: 'inline-block',
    background: '#dc2626',
    color: '#fff',
    fontSize: 11,
    fontWeight: 'bold',
    padding: '4px 10px',
    borderRadius: 99,
  },
  subBox: {
    background: '#0f172a',
    border: '1px solid #334155',
    borderRadius: 10,
    padding: 16,
  },
  logBox: {
    background: '#090d16',
    border: '1px solid #1e293b',
    borderRadius: 8,
    padding: 12,
    height: 140,
    overflowY: 'auto',
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 1.6,
  },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: 13 },
  th: {
    textAlign: 'left',
    padding: '8px',
    borderBottom: '1px solid #334155',
    color: '#94a3b8',
  },
  td: { padding: '8px', borderBottom: '1px solid #1e293b' },
  btn: (bg, full = false) => ({
    background: bg,
    color: '#fff',
    border: 'none',
    padding: '10px 16px',
    borderRadius: 8,
    fontWeight: 'bold',
    cursor: 'pointer',
    width: full ? '100%' : 'auto',
  }),
};
