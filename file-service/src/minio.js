const { Client } = require("minio");

function createMinioClient() {
  return new Client({
    endPoint: process.env.MINIO_ENDPOINT,
    port: Number(process.env.MINIO_PORT),
    useSSL: String(process.env.MINIO_USE_SSL || "false") === "true",
    accessKey: process.env.MINIO_ACCESS_KEY,
    secretKey: process.env.MINIO_SECRET_KEY,
  });
}

async function ensureBuckets(minio) {
  const bucket = process.env.MINIO_BUCKET || "media-files";
  const thumbs = process.env.MINIO_THUMB_BUCKET || "thumbnails";

  const exists1 = await minio.bucketExists(bucket).catch(() => false);
  if (!exists1) await minio.makeBucket(bucket, "us-east-1");

  const exists2 = await minio.bucketExists(thumbs).catch(() => false);
  if (!exists2) await minio.makeBucket(thumbs, "us-east-1");

  return { bucket, thumbs };
}

module.exports = { createMinioClient, ensureBuckets };
