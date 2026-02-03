const { Pool } = require("pg");

const pool = new Pool({
  host: process.env.POSTGRES_HOST,
  port: Number(process.env.POSTGRES_PORT),
  database: process.env.POSTGRES_DB,
  user: process.env.POSTGRES_USER,
  password: process.env.POSTGRES_PASSWORD,
});

async function query(text, params) {
  return pool.query(text, params);
}

async function healthcheck() {
  const r = await pool.query("SELECT 1 as ok");
  return r.rows[0]?.ok === 1;
}

module.exports = { pool, query, healthcheck };
