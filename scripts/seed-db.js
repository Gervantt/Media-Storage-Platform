#!/usr/bin/env node

/**
 * Seed script to populate database with sample files
 * Usage: node scripts/seed-db.js
 */

const { Pool } = require("pg");
const { Client } = require("minio");
const { v4: uuidv4 } = require("uuid");
const fs = require("fs");
const path = require("path");

const isDocker = process.env.POSTGRES_HOST ? true : false;
const DB_CONFIG = {
  host: process.env.POSTGRES_HOST || "localhost",
  port: Number(process.env.POSTGRES_PORT || 5432),
  database: process.env.POSTGRES_DB || "appdb",
  user: process.env.POSTGRES_USER || "appuser",
  password: process.env.POSTGRES_PASSWORD || "appsecret",
};

const MINIO_CONFIG = {
  endPoint: process.env.MINIO_ENDPOINT || "localhost",
  port: Number(process.env.MINIO_PORT || 9000),
  useSSL: String(process.env.MINIO_USE_SSL || "false") === "true",
  accessKey: process.env.MINIO_ACCESS_KEY || "minioadmin",
  secretKey: process.env.MINIO_SECRET_KEY || "minioadmin",
};

const BUCKET = process.env.MINIO_BUCKET || "media-files";
const THUMB_BUCKET = process.env.MINIO_THUMB_BUCKET || "thumbnails";

const SAMPLE_FILES = [
  {
    original_name: "document.pdf",
    mime_type: "application/pdf",
    size_bytes: 245678,
    processed: true,
    user_id: null,
  },
  {
    original_name: "presentation.pptx",
    mime_type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    size_bytes: 3456789,
    processed: false,
  },
  {
    original_name: "spreadsheet.xlsx",
    mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    size_bytes: 1234567,
    processed: true,
  },
  {
    original_name: "photo.jpg",
    mime_type: "image/jpeg",
    size_bytes: 482103,
    processed: true,
    thumbnail_key: "sample-thumb-1.jpg",
  },
  {
    original_name: "screenshot.png",
    mime_type: "image/png",
    size_bytes: 891234,
    processed: true,
    thumbnail_key: "sample-thumb-2.jpg",
  },
  {
    original_name: "video.mp4",
    mime_type: "video/mp4",
    size_bytes: 12567890,
    processed: false,
  },
  {
    original_name: "archive.zip",
    mime_type: "application/zip",
    size_bytes: 4567890,
    processed: true,
  },
  {
    original_name: "code.js",
    mime_type: "text/javascript",
    size_bytes: 12345,
    processed: true,
  },
  {
    original_name: "readme.md",
    mime_type: "text/markdown",
    size_bytes: 5678,
    processed: true,
  },
  {
    original_name: "config.json",
    mime_type: "application/json",
    size_bytes: 2345,
    processed: true,
  },
];

async function getUserId() {
  try {
    const https = require("http");
    const data = new URLSearchParams({
      grant_type: "password",
      client_id: "media-api",
      username: "alice",
      password: "alice123",
    });

    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: "localhost",
          port: 8080,
          path: "/realms/media/protocol/openid-connect/token",
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Content-Length": data.toString().length,
          },
        },
        (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () => {
            try {
              const token = JSON.parse(body).access_token;
              const parts = token.split(".");
              const payload = JSON.parse(
                Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString()
              );
              resolve(payload.sub);
            } catch (e) {
              resolve("4d7b464a-85a3-4376-bb63-291fc2ec687d");
            }
          });
        }
      );
      req.on("error", () => {
        resolve("4d7b464a-85a3-4376-bb63-291fc2ec687d");
      });
      req.write(data.toString());
      req.end();
    });
  } catch (e) {
    return "4d7b464a-85a3-4376-bb63-291fc2ec687d";
  }
}

async function seedDatabase() {
  console.log("🌱 Starting database seeding...\n");

  const pool = new Pool(DB_CONFIG);
  try {
    await pool.query("SELECT 1");
    console.log("✅ Connected to PostgreSQL");
  } catch (e) {
    console.error("❌ Failed to connect to PostgreSQL:", e.message);
    process.exit(1);
  }

  const minio = new Client(MINIO_CONFIG);
  let minioConnected = false;
  try {
    await minio.bucketExists(BUCKET);
    minioConnected = true;
    console.log("✅ Connected to MinIO");
  } catch (e) {
    console.log("⚠️  MinIO not available (files will be created without objects)");
  }

  const userId = await getUserId();
  console.log(`👤 Using user ID: ${userId}\n`);

  try {
    const result = await pool.query("DELETE FROM files WHERE user_id = $1", [userId]);
    console.log(`🧹 Cleared ${result.rowCount} existing files`);
  } catch (e) {
    console.log("⚠️  Could not clear existing files (may not exist)");
  }

  console.log("\n📁 Creating sample files...\n");
  let created = 0;
  let skipped = 0;

  for (const file of SAMPLE_FILES) {
    try {
      const id = uuidv4();
      const objectKey = `${userId}/${id}-${file.original_name}`.replace(/\s+/g, "_");

      if (minioConnected) {
        try {
          const dummyContent = Buffer.alloc(Math.min(file.size_bytes, 1024)); // Max 1KB dummy data
          dummyContent.fill(0);
          await minio.putObject(BUCKET, objectKey, dummyContent, dummyContent.length, {
            "Content-Type": file.mime_type,
          });
        } catch (e) {
        }
      }

      const result = await pool.query(
        `INSERT INTO files (id, user_id, original_name, bucket, object_key, mime_type, size_bytes, processed, thumbnail_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (object_key) DO NOTHING
         RETURNING id`,
        [
          id,
          userId,
          file.original_name,
          BUCKET,
          objectKey,
          file.mime_type,
          file.size_bytes,
          file.processed || false,
          file.thumbnail_key || null,
        ]
      );

      if (result.rows.length > 0) {
        console.log(`  ✅ ${file.original_name} (${(file.size_bytes / 1024).toFixed(1)} KB)`);
        created++;
      } else {
        console.log(`  ⏭️  ${file.original_name} (already exists)`);
        skipped++;
      }
    } catch (e) {
      console.error(`  ❌ ${file.original_name}: ${e.message}`);
    }
  }

  const totalResult = await pool.query("SELECT COUNT(*) as count FROM files WHERE user_id = $1", [userId]);
  const totalFiles = parseInt(totalResult.rows[0].count);

  console.log(`\n📊 Summary:`);
  console.log(`   Created: ${created} files`);
  console.log(`   Skipped: ${skipped} files`);
  console.log(`   Total in DB: ${totalFiles} files\n`);

  await pool.end();
  console.log("✨ Database seeding completed!\n");
}

seedDatabase().catch((e) => {
  console.error("❌ Error:", e);
  process.exit(1);
});

