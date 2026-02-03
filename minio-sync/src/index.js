const { createMinioClient } = require("./minio");
const { query } = require("./db");
const { v4: uuidv4 } = require("uuid");

const SYNC_INTERVAL_MS = Number(process.env.SYNC_INTERVAL_MS || 60000); // Default: 1 minute
const BUCKET = process.env.MINIO_BUCKET || "media-files";
const THUMB_BUCKET = process.env.MINIO_THUMB_BUCKET || "thumbnails";

const minio = createMinioClient();

function extractUserIdFromKey(objectKey) {
  const parts = objectKey.split("/");
  if (parts.length >= 2) {
    return parts[0];
  }
  return null;
}

function extractOriginalName(objectKey) {
  const parts = objectKey.split("/");
  if (parts.length >= 2) {
    const filenamePart = parts.slice(1).join("/");
    // Remove UUID prefix if present (format: {uuid}-{filename})
    const match = filenamePart.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(.+)$/i);
    if (match) {
      return match[1];
    }
    return filenamePart;
  }
  return objectKey;
}

/**
 * Get all objects from MinIO bucket
 */
async function getAllMinioObjects(bucket) {
  const objects = [];
  const stream = minio.listObjects(bucket, "", true);
  
  return new Promise((resolve, reject) => {
    stream.on("data", (obj) => {
      objects.push(obj);
    });
    stream.on("end", () => {
      resolve(objects);
    });
    stream.on("error", reject);
  });
}

/**
 * Get object metadata from MinIO
 */
async function getObjectMetadata(bucket, objectKey) {
  try {
    const stat = await minio.statObject(bucket, objectKey);
    const metaData = stat.metaData || {};
    const contentType = 
      metaData["content-type"] || 
      metaData["Content-Type"] || 
      metaData["CONTENT-TYPE"] ||
      "application/octet-stream";
    
    return {
      size: stat.size,
      mimeType: contentType,
      lastModified: stat.lastModified,
    };
  } catch (e) {
    return null;
  }
}

/**
 * Sync MinIO objects with database
 */
async function syncMinioToDatabase() {
  console.log(`🔄 Starting sync at ${new Date().toISOString()}`);
  
  try {
    const minioObjects = await getAllMinioObjects(BUCKET);
    console.log(`📦 Found ${minioObjects.length} objects in MinIO bucket "${BUCKET}"`);

    const dbRecords = await query("SELECT id, user_id, object_key, size_bytes, mime_type FROM files");
    const dbRecordsByKey = new Map();
    dbRecords.rows.forEach((row) => {
      dbRecordsByKey.set(row.object_key, row);
    });
    console.log(`💾 Found ${dbRecords.rows.length} records in database`);

    let added = 0;
    let updated = 0;
    let deleted = 0;
    let errors = 0;

    const minioKeys = new Set();
    for (const obj of minioObjects) {
      const objectKey = obj.name;
      minioKeys.add(objectKey);

      try {
        const metadata = await getObjectMetadata(BUCKET, objectKey);
        if (!metadata) {
          console.warn(`⚠️  Could not get metadata for ${objectKey}`);
          continue;
        }

        const userId = extractUserIdFromKey(objectKey);
        const originalName = extractOriginalName(objectKey);

        const dbRecord = dbRecordsByKey.get(objectKey);

        if (!dbRecord) {
          const id = uuidv4();
          await query(
            `INSERT INTO files (id, user_id, original_name, bucket, object_key, mime_type, size_bytes)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (object_key) DO NOTHING`,
            [id, userId || "unknown", originalName, BUCKET, objectKey, metadata.mimeType, metadata.size]
          );
          added++;
          console.log(`  ✅ Added: ${objectKey}`);
        } else {
          if (dbRecord.size_bytes !== metadata.size || dbRecord.mime_type !== metadata.mimeType) {
            await query(
              `UPDATE files SET size_bytes=$1, mime_type=$2 WHERE object_key=$3`,
              [metadata.size, metadata.mimeType, objectKey]
            );
            updated++;
            console.log(`  🔄 Updated: ${objectKey} (size: ${dbRecord.size_bytes} -> ${metadata.size}, mime: ${dbRecord.mime_type} -> ${metadata.mimeType})`);
          }
        }
      } catch (e) {
        errors++;
        console.error(`  ❌ Error processing ${objectKey}:`, e.message);
      }
    }

    for (const dbRecord of dbRecords.rows) {
      if (!minioKeys.has(dbRecord.object_key)) {
        await query("DELETE FROM files WHERE object_key=$1", [dbRecord.object_key]);
        deleted++;
        console.log(`  🗑️  Deleted from DB (not in MinIO): ${dbRecord.object_key}`);
      }
    }

    console.log(`✨ Sync completed: +${added} added, ~${updated} updated, -${deleted} deleted, ${errors} errors`);
  } catch (e) {
    console.error(`❌ Sync failed:`, e);
  }
}

/**
 * Main bootstrap function
 */
async function bootstrap() {
  console.log("🚀 MinIO Sync Service starting...");
  console.log(`📊 Sync interval: ${SYNC_INTERVAL_MS / 1000}s`);
  console.log(`📦 Bucket: ${BUCKET}`);


  await syncMinioToDatabase();

  setInterval(async () => {
    await syncMinioToDatabase();
  }, SYNC_INTERVAL_MS);

  console.log("✅ MinIO Sync Service running");
}

bootstrap().catch((e) => {
  console.error("Fatal bootstrap error:", e);
  process.exit(1);
});