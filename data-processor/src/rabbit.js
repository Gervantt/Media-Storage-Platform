const amqplib = require("amqplib");

async function connectRabbit() {
  const url = process.env.RABBITMQ_URL || "amqp://guest:guest@rabbitmq:5672";
  const queue = process.env.RABBITMQ_QUEUE || "tasks";
  const conn = await amqplib.connect(url);
  const ch = await conn.createChannel();
  await ch.assertQueue(queue, { durable: true });
  ch.prefetch(1);
  return { conn, ch, queue };
}

module.exports = { connectRabbit };
