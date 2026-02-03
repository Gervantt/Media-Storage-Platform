const { redis } = require("./redis");
const crypto = require("crypto");

const SESSION_TTL = Number(process.env.SESSION_TTL_SECONDS || 3600);
const TOKEN_CACHE_TTL = Number(process.env.TOKEN_CACHE_TTL_SECONDS || 300);

/**
 * Generate a session key from token
 */
function getSessionKey(token) {
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  return `session:${hash}`;
}

/**
 * Get user session key by user ID
 */
function getUserSessionKey(userId) {
  return `user:session:${userId}`;
}

/**
 * Store validated token session in Redis
 */
async function setSession(token, userData) {
  try {
    const sessionKey = getSessionKey(token);
    const userId = userData.sub || userData.user_id;
    const userSessionKey = getUserSessionKey(userId);
    
    const sessionData = {
      userId: userId,
      email: userData.email,
      username: userData.preferred_username || userData.username,
      exp: userData.exp,
      iat: userData.iat,
      cachedAt: Date.now(),
    };
    
    await redis.setex(sessionKey, TOKEN_CACHE_TTL, JSON.stringify(sessionData));
  
    await redis.sadd(userSessionKey, sessionKey);
    await redis.expire(userSessionKey, SESSION_TTL);
    
    return true;
  } catch (error) {
    console.warn("Failed to cache session:", error.message);
    return false;
  }
}

/**
 * Get cached session from Redis
 */
async function getSession(token) {
  try {
    const sessionKey = getSessionKey(token);
    const cached = await redis.get(sessionKey);
    
    if (!cached) {
      return null;
    }
    
    const sessionData = JSON.parse(cached);
    
    if (sessionData.exp && sessionData.exp * 1000 < Date.now()) {
      await invalidateSession(token);
      return null;
    }
    
    return sessionData;
  } catch (error) {
    console.warn("Failed to get session from cache:", error.message);
    return null;
  }
}

/**
 * Invalidate session (logout)
 */
async function invalidateSession(token) {
  try {
    const sessionKey = getSessionKey(token);
    const sessionData = await redis.get(sessionKey);
    
    if (sessionData) {
      const data = JSON.parse(sessionData);
      const userSessionKey = getUserSessionKey(data.userId);
      
      await redis.del(sessionKey);
      await redis.del(userSessionKey);
    }
    
    return true;
  } catch (error) {
    console.warn("Failed to invalidate session:", error.message);
    return false;
  }
}

/**
 * Invalidate all sessions for a user
 */
async function invalidateUserSessions(userId) {
  try {
    const userSessionKey = getUserSessionKey(userId);
    const sessionKeys = await redis.smembers(userSessionKey);
    
    if (sessionKeys.length > 0) {
      await redis.del(...sessionKeys);
    }
    
    await redis.del(userSessionKey);
    
    return true;
  } catch (error) {
    console.warn("Failed to invalidate user sessions:", error.message);
    return false;
  }
}

/**
 * Check if Redis is available
 */
async function isAvailable() {
  try {
    await redis.ping();
    return true;
  } catch (error) {
    return false;
  }
}

module.exports = {
  setSession,
  getSession,
  invalidateSession,
  invalidateUserSessions,
  isAvailable,
};

