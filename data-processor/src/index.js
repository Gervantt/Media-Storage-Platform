const express = require("express");
const morgan = require("morgan");

const { createMinioClient } = require("./minio");
const { connectRabbit } = require("./rabbit");
const { query } = require("./db");
const { jobsTotal, jobDuration, metricsHandler } = require("./metrics");
const { makeThumbnailJpeg } = require("./thumbnail");

const app = express();
const PORT = Number(process.env.PROCESSOR_PORT);

app.use(morgan("combined"));

app.get("/health", (req, res) => res.json({ status: "ok", service: "data-processor" }));
app.get("/metrics", metricsHandler);

const minio = createMinioClient();
const thumbBucket = process.env.MINIO_THUMB_BUCKET || "thumbnails";

function streamToBuffer(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
}

async function processJob(msg) {
  const started = process.hrtime.bigint();
  try {
    const payload = JSON.parse(msg.content.toString("utf-8"));
    const { fileId, bucket, objectKey, mimeType } = payload;

    if (!String(mimeType || "").startsWith("image/")) {
      await query("UPDATE files SET processed=true WHERE id=$1", [fileId]);
      jobsTotal.labels("skipped").inc();
      return;
    }

    const objectStream = await minio.getObject(bucket, objectKey);
    const buf = await streamToBuffer(objectStream);

    const thumbBuf = await makeThumbnailJpeg(buf);
    const thumbKey = `${objectKey}.thumb.jpg`;

    await minio.putObject(thumbBucket, thumbKey, thumbBuf, thumbBuf.length, { "Content-Type": "image/jpeg" });
    await query("UPDATE files SET processed=true, thumbnail_key=$2 WHERE id=$1", [fileId, thumbKey]);

    jobsTotal.labels("ok").inc();
  } catch (e) {
    jobsTotal.labels("error").inc();
    throw e;
  } finally {
    const ended = process.hrtime.bigint();
    const seconds = Number(ended - started) / 1e9;
    jobDuration.labels("thumbnail").observe(seconds);
  }
}

async function bootstrap() {
  const rabbit = await connectRabbit();

  rabbit.ch.consume(
    rabbit.queue,
    async (msg) => {
      if (!msg) return;
      try {
        await processJob(msg);
        rabbit.ch.ack(msg);
      } catch (e) {
        console.error("❌ job failed:", e.message);
        rabbit.ch.nack(msg, false, false);
      }
    },
    { noAck: false }
  );

  app.listen(PORT, () => console.log(`✅ Data Processor listening on :${PORT}`));
  console.log(`👂 Consuming RabbitMQ queue: ${rabbit.queue}`);
}

bootstrap().catch((e) => {
  console.error("Fatal bootstrap error:", e);
  process.exit(1);
});
