/**
 * Database connection & query helper
 * Uses pg (node-postgres) with connection pooling
 */
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL ||
    `postgresql://${process.env.POSTGRES_USER || 'recruiter'}:${process.env.POSTGRES_PASSWORD || 'securepass123'}@${process.env.POSTGRES_HOST || 'localhost'}:${process.env.POSTGRES_PORT || 5432}/${process.env.POSTGRES_DB || 'resume_screening'}`,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

pool.on('error', (err) => {
  console.error('Unexpected database error:', err);
});

/**
 * Execute a query with optional parameters
 * @param {string} text - SQL query
 * @param {Array}  params - Query parameters
 * @returns {Promise<pg.QueryResult>}
 */
async function query(text, params) {
  const start = Date.now();
  try {
    const res = await pool.query(text, params);
    const duration = Date.now() - start;
    if (process.env.NODE_ENV === 'development') {
      console.log('Query executed:', { text: text.substring(0, 80), duration, rows: res.rowCount });
    }
    return res;
  } catch (error) {
    console.error('Database query error:', error.message);
    throw error;
  }
}

/**
 * Get a single row
 */
async function getOne(text, params) {
  const res = await query(text, params);
  return res.rows[0] || null;
}

/**
 * Get multiple rows
 */
async function getMany(text, params) {
  const res = await query(text, params);
  return res.rows;
}

/**
 * Check database connection
 */
async function ping() {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

module.exports = { query, getOne, getMany, ping, pool };
