const jwt = require("jsonwebtoken");
const jwksClient = require("jwks-rsa");
const { getSession, setSession, invalidateSession } = require("./session");

function createAuthMiddleware({ keycloakUrl, realm, audience }) {
  const issuer = `${keycloakUrl.replace(/\/$/, "")}/realms/${realm}`;
  const jwksUri = `${issuer}/protocol/openid-connect/certs`;

  const client = jwksClient({
    jwksUri,
    cache: true,
    cacheMaxEntries: 5,
    cacheMaxAge: 10 * 60 * 1000,
    rateLimit: true,
    jwksRequestsPerMinute: 10,
    timeout: 5000,
  });

  function getKey(header, cb) {
    client.getSigningKey(header.kid, (err, key) => {
      if (err) return cb(err);
      const signingKey = key.getPublicKey();
      cb(null, signingKey);
    });
  }

  const issuers = [];
  
  issuers.push(issuer);
  
  let alternativeIssuer;
  if (issuer.includes("keycloak:8080")) {
    alternativeIssuer = issuer.replace(/keycloak:8080/g, "localhost:8080");
  } else if (issuer.includes("localhost:8080")) {
    alternativeIssuer = issuer.replace(/localhost:8080/g, "keycloak:8080");
  }
  
  if (alternativeIssuer && alternativeIssuer !== issuer) {
    issuers.push(alternativeIssuer);
  }

  function verifyToken(token, issuerToTry, options = {}) {
    return new Promise((resolve, reject) => {
      jwt.verify(
        token,
        getKey,
        {
          issuer: issuerToTry,
          algorithms: ["RS256"],
          ...options,
        },
        (err, decoded) => {
          if (err) reject(err);
          else resolve(decoded);
        }
      );
    });
  }

  return function auth(req, res, next) {
    if (req.path === "/health" || req.path === "/metrics") return next();

    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice("Bearer ".length) : null;
    if (!token) return res.status(401).json({ error: "Missing Bearer token" });

    getSession(token)
      .then((cachedSession) => {
        if (cachedSession) {
          req.user = cachedSession;
          return next();
        }

        let attempts = 0;
        const tryVerify = (issuerIndex) => {
          if (issuerIndex >= issuers.length) {
            return res.status(401).json({ error: "Invalid token", details: "Token issuer validation failed for all known issuers" });
          }

          const issuerToTry = issuers[issuerIndex];
          const options = {
            audience: audience || undefined,
            ignoreExpiration: false,
          };

          verifyToken(token, issuerToTry, options)
            .then((decoded) => {
              setSession(token, decoded).catch((err) => {
                console.warn("Failed to cache session:", err.message);
              });
              
              req.user = decoded;
              return next();
            })
            .catch((err) => {
              const errName = String(err?.name || "");
              const errMsg = String(err?.message || "").toLowerCase();
              
              if (errName === "JsonWebTokenError" && /audience/i.test(errMsg)) {
                return verifyToken(token, issuerToTry, { ignoreExpiration: false })
                  .then((decoded) => {
                    setSession(token, decoded).catch((err) => {
                      console.warn("Failed to cache session:", err.message);
                    });
                    
                    req.user = decoded;
                    return next();
                  })
                  .catch(() => {
                    return tryVerify(issuerIndex + 1);
                  });
              }
              
              if (errName === "JsonWebTokenError" && /issuer/i.test(errMsg)) {
                return tryVerify(issuerIndex + 1);
              }
              
              return tryVerify(issuerIndex + 1);
            });
        };

        tryVerify(0);
      })
      .catch((err) => {
        console.warn("Redis session cache error, falling back to direct verification:", err.message);
        
        let attempts = 0;
        const tryVerify = (issuerIndex) => {
          if (issuerIndex >= issuers.length) {
            return res.status(401).json({ error: "Invalid token", details: "Token issuer validation failed for all known issuers" });
          }

          const issuerToTry = issuers[issuerIndex];
          const options = {
            audience: audience || undefined,
            ignoreExpiration: false,
          };

          verifyToken(token, issuerToTry, options)
            .then((decoded) => {
              req.user = decoded;
              return next();
            })
            .catch((err) => {
              const errName = String(err?.name || "");
              const errMsg = String(err?.message || "").toLowerCase();
              
              if (errName === "JsonWebTokenError" && /audience/i.test(errMsg)) {
                return verifyToken(token, issuerToTry, { ignoreExpiration: false })
                  .then((decoded) => {
                    req.user = decoded;
                    return next();
                  })
                  .catch(() => {
                    return tryVerify(issuerIndex + 1);
                  });
              }
              
              if (errName === "JsonWebTokenError" && /issuer/i.test(errMsg)) {
                return tryVerify(issuerIndex + 1);
              }
              
              return tryVerify(issuerIndex + 1);
            });
        };

        tryVerify(0);
      });
  };
}

module.exports = { createAuthMiddleware };
