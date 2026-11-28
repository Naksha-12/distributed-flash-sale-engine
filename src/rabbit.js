const amqp = require('amqplib');
const config = require('./config');
const db = require('./db');

const QUEUE_NAME = 'flash_sale_orders';
let channel = null;

async function initRabbit() {
  while (!channel) {
    try {
      const connection = await amqp.connect(config.RABBITMQ_URL);
      channel = await connection.createChannel();
      await channel.assertQueue(QUEUE_NAME, { durable: true });
      await channel.prefetch(50);

      console.log(`[${config.NODE_ID}] RabbitMQ connected. Starting order consumer...`);

      channel.consume(QUEUE_NAME, async (msg) => {
        if (!msg) return;
        try {
          const order = JSON.parse(msg.content.toString());
          order.processedByNode = config.NODE_ID;
          await db.saveOrder(order);
          channel.ack(msg);
        } catch (err) {
          console.error('[RabbitMQ Consumer Error]', err);
          channel.nack(msg, false, true);
        }
      });
    } catch (err) {
      console.log(`[${config.NODE_ID}] Waiting for RabbitMQ...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

function publishOrder(orderPayload) {
  if (!channel) {
    throw new Error('RabbitMQ channel not initialized');
  }
  return channel.sendToQueue(
    QUEUE_NAME,
    Buffer.from(JSON.stringify(orderPayload)),
    { persistent: true }
  );
}

module.exports = { initRabbit, publishOrder };
