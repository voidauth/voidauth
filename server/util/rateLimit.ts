import { rateLimit } from 'express-rate-limit'
import appConfig, { basePath } from './config'

// Standard Rate Limit, 100 per second over 10 minute window
//  very permissive as this will also apply to all downstream ProxyAuth Domains
const rateWindowS = 10 * 60 // 10 minutes
export const standardRateLimit = rateLimit({
  windowMs: rateWindowS * 1000,
  max: rateWindowS * 100, // max 100 requests per second
  legacyHeaders: false,
})

// Sensitive Rate Limit, default 1 per second over 1 minute window
//  for sensitive endpoints to limit exposure to DDOS vulnerable endpoints
//  especially those that modify the database or are hardware intensive
const sensitiveRateWindowS = 1 * 60 // 1 minute
const authzPathPrefix = `${basePath()}/api/authz/`.toLowerCase()
export const sensitiveRateLimit = rateLimit({
  windowMs: sensitiveRateWindowS * 1000,
  max: appConfig.API_RATELIMIT,
  legacyHeaders: false,
  // Authz checks are read-only and can use any HTTP method
  skip: req => req.path.toLowerCase().startsWith(authzPathPrefix),
})
