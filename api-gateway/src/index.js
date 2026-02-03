const express = require("express");
const morgan = require("morgan");
const { createProxyMiddleware } = require("http-proxy-middleware");
const { createAuthMiddleware } = require("./auth");
const { metricsMiddleware, metricsHandler } = require("./metrics");
const { query, getDatabase } = require("./db");
const { createMinioClient } = require("./minio");
const { invalidateSession, invalidateUserSessions } = require("./session");

const app = express();

const PORT = Number(process.env.GATEWAY_PORT);
const FILE_SERVICE_URL = process.env.FILE_SERVICE_URL;

const KEYCLOAK_URL = process.env.KEYCLOAK_URL;
const KEYCLOAK_REALM = process.env.KEYCLOAK_REALM;
const KEYCLOAK_AUDIENCE = process.env.KEYCLOAK_AUDIENCE;

let minio;
try {
  minio = createMinioClient();
} catch (e) {
  console.warn("MinIO client initialization failed:", e.message);
}

app.use(morgan("combined"));
app.use(metricsMiddleware);

// CORS middleware
app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization");
  if (req.method === "OPTIONS") {
    return res.sendStatus(200);
  }
  next();
});

app.use(express.json());

app.get("/health", (req, res) => res.json({ status: "ok", service: "api-gateway" }));
app.get("/metrics", metricsHandler);

app.post("/api/logout", async (req, res) => {
  try {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice("Bearer ".length) : null;
    
    if (token) {
      await invalidateSession(token);
      res.json({ success: true, message: "Session invalidated" });
    } else {
      res.status(400).json({ error: "No token provided" });
    }
  } catch (error) {
    console.error("Logout error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.post("/api/logout-all", async (req, res) => {
  try {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice("Bearer ".length) : null;
    
    if (!token) {
      return res.status(401).json({ error: "Authorization required" });
    }
    
    const userId = extractUserIdFromToken(req);
    if (!userId) {
      return res.status(401).json({ error: "Invalid token" });
    }
    
    await invalidateUserSessions(userId);
    res.json({ success: true, message: "All user sessions invalidated" });
  } catch (error) {
    console.error("Logout all error:", error);
    res.status(500).json({ error: error.message });
  }
});

function extractUserIdFromToken(req) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }
  
  try {
    const token = authHeader.substring(7);
    const tokenParts = token.split('.');
    if (tokenParts.length === 3) {
      const payload = JSON.parse(Buffer.from(tokenParts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString());
      return payload.sub || null;
    }
  } catch (e) {
    console.warn("Failed to extract user_id from token:", e.message);
  }
  return null;
}

app.get("/api/endpoints", (req, res) => {
  res.json({
    endpoints: {
      "GET /health": "API Gateway health check",
      "GET /metrics": "Service metrics",
      "GET /api/endpoints": "List all available endpoints (this endpoint)",
      "POST /api/logout": "Logout - invalidate current session in Redis",
      "POST /api/logout-all": "Logout all sessions for current user (requires auth)",
      "GET /api/db/files": "Get files directly from database (bypasses file-service)",
      "GET /api/db/get-database": "Get all files from database using getDatabase function",
      "GET /api/db/stats": "Get database statistics (file counts, sizes, etc.)",
      "GET /api/db/check": "Check if database has any data",
      "GET /api/db/users": "Get all users (synced from Keycloak)",
      "GET /api/db/users/:id": "Get user by ID",
      "GET /api/db/tables": "Get database tables schema information (columns, indexes, foreign keys)",
      "GET /api/files": "List files (proxied to file-service, requires auth)",
      "GET /api/files/:id": "Get file metadata (proxied to file-service, requires auth)",
      "GET /api/files/:id/download": "Download file (proxied to file-service, requires auth)",
      "GET /api/files/:id/thumbnail": "Get thumbnail (proxied to file-service, requires auth)",
      "POST /api/files/upload": "Upload file (proxied to file-service, requires auth)",
      "DELETE /api/files/:id": "Delete file (proxied to file-service, requires auth)"
    },
    note: "Endpoints marked as 'requires auth' need a valid Bearer token in Authorization header. Sessions are cached in Redis for performance."
  });
});

app.get("/api/db/check", async (req, res) => {
  try {
    const result = await query("SELECT COUNT(*) as count FROM files");
    const count = parseInt(result.rows[0].count);
    res.json({
      hasData: count > 0,
      fileCount: count,
      message: count > 0 ? `Database contains ${count} file(s)` : "Database is empty"
    });
  } catch (error) {
    console.error("Database check error:", error);
    res.status(500).json({ error: error.message, hasData: false });
  }
});

app.get("/api/db/stats", async (req, res) => {
  try {
    const stats = await query(`
      SELECT 
        COUNT(*) as total_files,
        COUNT(*) FILTER (WHERE processed = true) as processed_files,
        COUNT(*) FILTER (WHERE processed = false) as pending_files,
        SUM(size_bytes) as total_size_bytes,
        COUNT(DISTINCT user_id) as unique_users,
        MIN(created_at) as oldest_file,
        MAX(created_at) as newest_file
      FROM files
    `);
    
    const fileTypes = await query(`
      SELECT 
        mime_type,
        COUNT(*) as count,
        SUM(size_bytes) as total_size
      FROM files
      GROUP BY mime_type
      ORDER BY count DESC
      LIMIT 10
    `);
    
    const users = await query(`
      SELECT 
        u.id as user_id,
        u.username,
        u.email,
        u.first_name,
        u.last_name,
        COUNT(f.id) as file_count,
        COALESCE(SUM(f.size_bytes), 0) as total_size
      FROM users u
      LEFT JOIN files f ON f.user_id = u.id
      GROUP BY u.id, u.username, u.email, u.first_name, u.last_name
      ORDER BY file_count DESC
      LIMIT 10
    `);
    
    res.json({
      summary: stats.rows[0],
      topFileTypes: fileTypes.rows,
      topUsers: users.rows
    });
  } catch (error) {
    console.error("Database stats error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/db/users", async (req, res) => {
  try {
    const result = await query(`
      SELECT 
        id,
        username,
        email,
        first_name,
        last_name,
        enabled,
        email_verified,
        realm_id,
        created_at,
        updated_at
      FROM users
      ORDER BY created_at DESC
    `);
    
    res.json(result.rows);
  } catch (error) {
    console.error("Database users query error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/db/users/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await query(
      `SELECT 
        id,
        username,
        email,
        first_name,
        last_name,
        enabled,
        email_verified,
        realm_id,
        created_at,
        updated_at
      FROM users
      WHERE id = $1`,
      [id]
    );
    
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "User not found" });
    }
    
    res.json(result.rows[0]);
  } catch (error) {
    console.error("Database user query error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/db/files", async (req, res) => {
  try {
    const userId = extractUserIdFromToken(req);

    let sql = "SELECT id, original_name, mime_type, size_bytes, processed, thumbnail_key, created_at FROM files";
    let params = [];
    
    if (userId) {
      sql += " WHERE user_id=$1 ORDER BY created_at DESC LIMIT 200";
      params = [userId];
    } else {
      sql += " ORDER BY created_at DESC LIMIT 200";
    }

    const result = await query(sql, params);
    res.json(result.rows);
  } catch (error) {
    console.error("Database query error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/db/get-database", async (req, res) => {
  try {
    const files = await getDatabase();
    res.json(files);
  } catch (error) {
    console.error("getDatabase error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.get("/api/db/files/:id/download", async (req, res) => {
  try {
    if (!minio) {
      return res.status(503).json({ error: "MinIO client not available" });
    }

    const { id } = req.params;
    const userId = extractUserIdFromToken(req);

    let sql = "SELECT * FROM files WHERE id=$1";
    let params = [id];
    
    if (userId) {
      sql += " AND user_id=$2";
      params.push(userId);
    }

    const result = await query(sql, params);
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "File not found" });
    }

    const file = result.rows[0];
    
    res.setHeader("Content-Type", file.mime_type);
    res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(file.original_name)}"`);

    const stream = await minio.getObject(file.bucket, file.object_key);
    stream.on("error", (e) => {
      console.error("MinIO stream error:", e);
      if (!res.headersSent) {
        res.status(500).json({ error: e.message });
      }
    });
    stream.pipe(res);
  } catch (error) {
    console.error("Download error:", error);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message });
    }
  }
});

app.delete("/api/db/files/:id", async (req, res) => {
  try {
    if (!minio) {
      return res.status(503).json({ error: "MinIO client not available" });
    }

    const { id } = req.params;
    const userId = extractUserIdFromToken(req);
    
    if (!userId) {
      return res.status(401).json({ error: "Authorization required. Please provide a valid token." });
    }

    const result = await query("SELECT * FROM files WHERE id=$1 AND user_id=$2", [id, userId]);
    if (result.rowCount === 0) {
      return res.status(404).json({ error: "File not found" });
    }

    const file = result.rows[0];

    await minio.removeObject(file.bucket, file.object_key).catch((e) => {
      console.warn("Failed to delete object from MinIO:", e.message);
    });
    
    if (file.thumbnail_key) {
      await minio.removeObject(process.env.MINIO_THUMB_BUCKET || "thumbnails", file.thumbnail_key).catch((e) => {
        console.warn("Failed to delete thumbnail from MinIO:", e.message);
      });
    }

    await query("DELETE FROM files WHERE id=$1 AND user_id=$2", [id, userId]);

    res.json({ deleted: true, id });
  } catch (error) {
    console.error("Delete error:", error);
    res.status(500).json({ error: error.message });
  }
});

app.use(createAuthMiddleware({ keycloakUrl: KEYCLOAK_URL, realm: KEYCLOAK_REALM, audience: KEYCLOAK_AUDIENCE }));

app.use(
  "/api",
  createProxyMiddleware({
    target: FILE_SERVICE_URL,
    changeOrigin: true,
    ws: false,
    pathRewrite: { "^/api": "" },
    onProxyReq: (proxyReq, req) => {
      if (req.user && req.user.sub) proxyReq.setHeader("x-user-id", req.user.sub);
    },
    filter: (pathname, req) => {
      return !pathname.startsWith("/api/db") && pathname !== "/api/endpoints";
    },
  })
);

app.listen(PORT, () => {
  console.log(`✅ API Gateway listening on :${PORT}`);
  console.log(`➡️  Proxying /api/* to ${FILE_SERVICE_URL}`);
});
