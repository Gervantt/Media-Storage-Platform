const express = require("express");
const morgan = require("morgan");
const multer = require("multer");
const { v4: uuidv4 } = require("uuid");

const { createAuthMiddleware } = require("./auth");
const { query, healthcheck } = require("./db");
const { redis } = require("./cache");
const { createMinioClient, ensureBuckets } = require("./minio");
const { connectRabbit } = require("./rabbit");
const { metricsMiddleware, metricsHandler } = require("./metrics");

const app = express();
const PORT = Number(process.env.FILE_SERVICE_PORT || 3002);

const KEYCLOAK_URL = process.env.KEYCLOAK_URL || "http://keycloak:8080";
const KEYCLOAK_REALM = process.env.KEYCLOAK_REALM || "media";
const KEYCLOAK_AUDIENCE = process.env.KEYCLOAK_AUDIENCE || "media-api";
const FILES_LIST_TTL = Number(process.env.FILES_LIST_TTL_SECONDS || 300);

app.use(morgan("combined"));
app.use(metricsMiddleware);
app.use(express.json());

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 50 * 1024 * 1024 } }); // 50MB demo

let minio;
let buckets;
let rabbit;

app.get("/health", async (req, res) => {
  try {
    const dbOk = await healthcheck();
    const redisOk = (await redis.ping()) === "PONG";
    res.json({ status: "ok", service: "file-service", dbOk, redisOk, buckets });
  } catch (e) {
    res.status(500).json({ status: "error", error: e.message });
  }
});

app.get("/metrics", metricsHandler);

app.use(createAuthMiddleware({ keycloakUrl: KEYCLOAK_URL, realm: KEYCLOAK_REALM, audience: KEYCLOAK_AUDIENCE }));

function getUserId(req) {
  return req.user?.sub || req.headers["x-user-id"];
}

app.get("/files", async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: "No userId in token" });

  const cacheKey = `files:list:${userId}`;
  const cached = await redis.get(cacheKey);
  if (cached) return res.json(JSON.parse(cached));

  const r = await query(
    "SELECT id, original_name, mime_type, size_bytes, processed, thumbnail_key, created_at FROM files WHERE user_id=$1 ORDER BY created_at DESC LIMIT 200",
    [userId]
  );
  await redis.set(cacheKey, JSON.stringify(r.rows), "EX", FILES_LIST_TTL);
  res.json(r.rows);
});

app.get("/files/:id", async (req, res) => {
  const userId = getUserId(req);
  const { id } = req.params;

  const r = await query("SELECT * FROM files WHERE id=$1 AND user_id=$2", [id, userId]);
  if (r.rowCount === 0) return res.status(404).json({ error: "Not found" });
  res.json(r.rows[0]);
});

app.post("/files/upload", upload.single("file"), async (req, res) => {
  const userId = getUserId(req);
  if (!userId) return res.status(401).json({ error: "No userId in token" });
  if (!req.file) return res.status(400).json({ error: "Missing file field" });

  const id = uuidv4();
  const objectKey = `${userId}/${id}-${req.file.originalname}`.replace(/\s+/g, "_");

  await minio.putObject(
    buckets.bucket,
    objectKey,
    req.file.buffer,
    req.file.size,
    { "Content-Type": req.file.mimetype }
  );

  const insert = await query(
    `INSERT INTO files (user_id, original_name, bucket, object_key, mime_type, size_bytes)
     VALUES ($1,$2,$3,$4,$5,$6)
     RETURNING id, user_id, original_name, mime_type, size_bytes, processed, created_at`,
    [userId, req.file.originalname, buckets.bucket, objectKey, req.file.mimetype, req.file.size]
  );

  await redis.del(`files:list:${userId}`);

  const msg = {
    fileId: insert.rows[0].id,
    userId,
    bucket: buckets.bucket,
    objectKey,
    mimeType: req.file.mimetype,
  };
  rabbit.ch.sendToQueue(rabbit.queue, Buffer.from(JSON.stringify(msg)), { persistent: true });

  res.status(201).json({ ...insert.rows[0], taskQueued: true });
});

app.get("/files/:id/download", async (req, res) => {
  const userId = getUserId(req);
  const { id } = req.params;

  const r = await query("SELECT * FROM files WHERE id=$1 AND user_id=$2", [id, userId]);
  if (r.rowCount === 0) return res.status(404).json({ error: "Not found" });

  const file = r.rows[0];
  res.setHeader("Content-Type", file.mime_type);
  res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(file.original_name)}"`);

  const stream = await minio.getObject(file.bucket, file.object_key);
  stream.on("error", (e) => res.status(500).end(e.message));
  stream.pipe(res);
});

app.get("/files/:id/thumbnail", async (req, res) => {
  const userId = getUserId(req);
  const { id } = req.params;

  const r = await query("SELECT * FROM files WHERE id=$1 AND user_id=$2", [id, userId]);
  if (r.rowCount === 0) return res.status(404).json({ error: "Not found" });

  const file = r.rows[0];
  if (!file.thumbnail_key) return res.status(404).json({ error: "Thumbnail not ready" });

  res.setHeader("Content-Type", "image/jpeg");
  const stream = await minio.getObject(process.env.MINIO_THUMB_BUCKET || "thumbnails", file.thumbnail_key);
  stream.on("error", (e) => res.status(500).end(e.message));
  stream.pipe(res);
});

app.delete("/files/:id", async (req, res) => {
  const userId = getUserId(req);
  const { id } = req.params;

  const r = await query("SELECT * FROM files WHERE id=$1 AND user_id=$2", [id, userId]);
  if (r.rowCount === 0) return res.status(404).json({ error: "Not found" });

  const file = r.rows[0];

  await minio.removeObject(file.bucket, file.object_key).catch(() => {});
  if (file.thumbnail_key) {
    await minio.removeObject(process.env.MINIO_THUMB_BUCKET || "thumbnails", file.thumbnail_key).catch(() => {});
  }
  await query("DELETE FROM files WHERE id=$1 AND user_id=$2", [id, userId]);

  await redis.del(`files:list:${userId}`);

  res.json({ deleted: true, id });
});

async function bootstrap() {
  minio = createMinioClient();
  buckets = await ensureBuckets(minio);
  rabbit = await connectRabbit();

  app.listen(PORT, () => {
    console.log(`✅ File Service listening on :${PORT}`);
    console.log(`📦 Buckets:`, buckets);
  });
}

bootstrap().catch((e) => {
  console.error("Fatal bootstrap error:", e);
  process.exit(1);
});
