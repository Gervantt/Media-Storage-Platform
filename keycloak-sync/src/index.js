const axios = require("axios");
const { query, healthcheck } = require("./db");

const KEYCLOAK_URL = process.env.KEYCLOAK_URL;
const KEYCLOAK_REALM = process.env.KEYCLOAK_REALM;
const KEYCLOAK_ADMIN = process.env.KEYCLOAK_ADMIN;
const KEYCLOAK_ADMIN_PASSWORD = process.env.KEYCLOAK_ADMIN_PASSWORD;
const SYNC_INTERVAL_MS = Number(process.env.SYNC_INTERVAL_MS); 

let adminToken = null;
let adminTokenExpiry = 0;

/**
 * Get admin access token from Keycloak
 */
async function getAdminToken() {
  if (adminToken && Date.now() < adminTokenExpiry) {
    return adminToken;
  }

  try {
    const tokenUrl = `${KEYCLOAK_URL}/realms/master/protocol/openid-connect/token`;
    const response = await axios.post(
      tokenUrl,
      new URLSearchParams({
        grant_type: "password",
        client_id: "admin-cli",
        username: KEYCLOAK_ADMIN,
        password: KEYCLOAK_ADMIN_PASSWORD,
      }),
      {
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      }
    );

    adminToken = response.data.access_token;
    adminTokenExpiry = Date.now() + (response.data.expires_in - 30) * 1000;

    console.log("✅ Admin token obtained");
    return adminToken;
  } catch (error) {
    console.error("❌ Failed to get admin token:", error.message);
    throw error;
  }
}

/**
 * Get all users from Keycloak realm
 */
async function getKeycloakUsers() {
  try {
    const token = await getAdminToken();
    const usersUrl = `${KEYCLOAK_URL}/admin/realms/${KEYCLOAK_REALM}/users`;

    const response = await axios.get(usersUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
      params: {
        max: 1000,
      },
    });

    return response.data || [];
  } catch (error) {
    console.error("❌ Failed to get users from Keycloak:", error.message);
    if (error.response) {
      console.error("Response status:", error.response.status);
      console.error("Response data:", error.response.data);
    }
    throw error;
  }
}

/**
 * Sync users from Keycloak to PostgreSQL
 */
async function syncUsers() {
  console.log(`\n🔄 Starting user sync at ${new Date().toISOString()}`);

  try {
    const dbOk = await healthcheck();
    if (!dbOk) {
      console.error("❌ Database health check failed");
      return;
    }

    const keycloakUsers = await getKeycloakUsers();
    console.log(`📥 Found ${keycloakUsers.length} users in Keycloak`);

    if (keycloakUsers.length === 0) {
      console.log("⚠️  No users found in Keycloak");
      return;
    }

    let created = 0;
    let updated = 0;
    let errors = 0;

    for (const kcUser of keycloakUsers) {
      try {
        const userId = kcUser.id;
        const username = kcUser.username || "";
        const email = kcUser.email || null;
        const firstName = kcUser.firstName || null;
        const lastName = kcUser.lastName || null;
        const enabled = kcUser.enabled !== false;
        const emailVerified = kcUser.emailVerified === true;

        const existing = await query(
          "SELECT id FROM users WHERE id = $1",
          [userId]
        );

        if (existing.rowCount === 0) {
          await query(
            `INSERT INTO users (id, username, email, first_name, last_name, enabled, email_verified, realm_id, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
             ON CONFLICT (id) DO UPDATE SET
               username = EXCLUDED.username,
               email = EXCLUDED.email,
               first_name = EXCLUDED.first_name,
               last_name = EXCLUDED.last_name,
               enabled = EXCLUDED.enabled,
               email_verified = EXCLUDED.email_verified,
               updated_at = NOW()`,
            [userId, username, email, firstName, lastName, enabled, emailVerified, KEYCLOAK_REALM]
          );
          created++;
          console.log(`  ✅ Created/Updated: ${username} (${userId.substring(0, 8)}...)`);
        } else {
          await query(
            `UPDATE users SET
               username = $2,
               email = $3,
               first_name = $4,
               last_name = $5,
               enabled = $6,
               email_verified = $7,
               updated_at = NOW()
             WHERE id = $1`,
            [userId, username, email, firstName, lastName, enabled, emailVerified]
          );
          updated++;
          console.log(`  🔄 Updated: ${username} (${userId.substring(0, 8)}...)`);
        }
      } catch (error) {
        errors++;
        console.error(`  ❌ Error syncing user ${kcUser.username || kcUser.id}:`, error.message);
      }
    }

    console.log(`\n✅ Sync completed: ${created} created/updated, ${updated} updated, ${errors} errors`);
  } catch (error) {
    console.error("❌ Sync failed:", error.message);
  }
}

/**
 * Bootstrap and start sync loop
 */
async function bootstrap() {
  console.log("🚀 Keycloak User Sync Service starting...");
  console.log(`📋 Configuration:`);
  console.log(`   Keycloak URL: ${KEYCLOAK_URL}`);
  console.log(`   Realm: ${KEYCLOAK_REALM}`);
  console.log(`   Sync Interval: ${SYNC_INTERVAL_MS}ms`);

  let dbReady = false;
  for (let i = 0; i < 30; i++) {
    dbReady = await healthcheck();
    if (dbReady) break;
    console.log(`⏳ Waiting for database... (${i + 1}/30)`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  if (!dbReady) {
    console.error("❌ Database not available after 60 seconds");
    process.exit(1);
  }

  console.log("✅ Database connected");

  let kcReady = false;
  for (let i = 0; i < 30; i++) {
    try {
      await getAdminToken();
      kcReady = true;
      break;
    } catch (e) {
      console.log(`⏳ Waiting for Keycloak... (${i + 1}/30)`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }

  if (!kcReady) {
    console.error("❌ Keycloak not available after 60 seconds");
    process.exit(1);
  }

  console.log("✅ Keycloak connected");

  await syncUsers();

  setInterval(syncUsers, SYNC_INTERVAL_MS);

  console.log(`\n✅ Sync service running. Next sync in ${SYNC_INTERVAL_MS / 1000}s\n`);
}

bootstrap().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});

