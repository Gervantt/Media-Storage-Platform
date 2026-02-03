const Redis = require("ioredis");

const redis = new Redis({
  host: process.env.REDIS_HOST,
  port: Number(process.env.REDIS_PORT),
  retryStrategy: (times) => {
    const delay = Math.min(times * 50, 2000);
    return delay;
  },
  maxRetriesPerRequest: 3,
});

redis.on("error", (err) => {
  console.warn("Redis connection error:", err.message);
});

redis.on("connect", () => {
  console.log("✅ Redis connected for session cache");
});

module.exports = { redis };

