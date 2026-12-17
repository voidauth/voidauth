import { Router, type Request } from 'express'
import { router as interactionRouter } from './interaction'
import { userRouter } from './user'
import { adminRouter } from './admin'
import { authRouter } from './auth'
import { publicRouter } from './public'
import { forwardAuthUrl, proxyAuth } from '../util/proxyAuth'
import appConfig, { sessionDomainReaches } from '../util/config'
import { logger } from '../util/logger'
import { transaction } from '../db/db'
import { zodValidate } from '../util/zodValidate'
import zod from 'zod'
import { getProxyAuthWithCache } from '../db/proxyAuth'
import { getUserByBasicAuth, getUserBySession, type RequestUser } from '../util/userMiddleware'

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user: RequestUser | undefined
    }
  }
}

export const router = Router()

router.use(async (req, _res, next) => {
  // Authz checks are read-only, so do not open a transaction for them
  const isAuthzRequest = req.path.toLowerCase().startsWith('/authz/')
  // If method is post-put-patch-delete then use transaction
  if (!isAuthzRequest && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    await transaction()
  }
  next()
})

// Set user on request
router.use(getUserBySession)

// proxy cookie auth endpoints
// Envoy ext_authz preserves the original method and appends the original path to the forward-auth endpoint
router.all(/^\/authz\/forward-auth(?:\/|$)/i, getUserByBasicAuth, async (req: Request, res) => {
  const rawUrl = forwardAuthUrl(req)

  const url = rawUrl ? URL.parse(rawUrl) : null
  if (!rawUrl || !url) {
    logger({
      level: 'error',
      message: 'Invalid X-Forwarded headers in ProxyAuth Domain request.',
      errors: [{
        message: 'X-Forwarded-* headers in a ProxyAuth Domain request were not properly set.',
      }],
    })
    res.sendStatus(400)
    return
  }

  await proxyAuth(rawUrl, 'forward-auth', req, res)
})

router.all('/authz/auth-request', getUserByBasicAuth, async (req: Request, res) => {
  const rawUrl = req.get('x-original-url')

  const url = rawUrl ? URL.parse(rawUrl) : null
  if (!rawUrl || !url) {
    logger({
      level: 'error',
      message: 'Invalid X-Original-Url header in ProxyAuth Domain request.',
      errors: [{
        message: 'X-Original-Url header in a ProxyAuth Domain request was not properly set.',
      }],
    })
    res.sendStatus(400)
    return
  }

  // Make sure the request host matches the hostname in the X-Original-Url header
  // This catches mismatched hosts, which can cause authentication bypass on some reverse proxy configurations (nginx)
  const requestHost = URL.parse(`${url.protocol}//${req.get('host') ?? ''}`)?.hostname
  if (!requestHost || requestHost !== url.hostname) {
    logger({
      level: 'error',
      message: 'X-Original-Url header hostname does not match Host header.',
      errors: [{
        message: 'X-Original-URL hostname does not match request Host.',
      }],
    })
    res.sendStatus(400)
    return
  }

  await proxyAuth(rawUrl, 'auth-request', req, res)
})

router.get('/cb',
  zodValidate({
    query: {
      defaultRedir: zod.stringbool().optional(),
      error: zod.string().optional(),
      error_description: zod.string().optional(),
      iss: zod.string().optional(),
    },
  }),
  (req, res) => {
    const { error, defaultRedir } = req.query
    if (error) {
      res.status(500).send({
        message: 'Error occurred during authentication.',
      })
      return
    }

    const redir = defaultRedir && appConfig.DEFAULT_REDIRECT ? appConfig.DEFAULT_REDIRECT : appConfig.APP_URL

    res.redirect(redir)
    return
  })

router.get('/proxyauth_cb',
  zodValidate({
    query: {
      error: zod.string().optional(),
      error_description: zod.string().optional(),
      iss: zod.string().optional(),
      proxyauth_url: zod.string().optional(),
    },
  }),
  async (req, res) => {
    const { error, proxyauth_url } = req.query
    if (error) {
      res.status(500).send({
        message: 'Error occurred during ProxyAuth authentication.',
      })
      return
    }

    const proxyAuthURL = proxyauth_url ? URL.parse(proxyauth_url) : null
    if (!proxyauth_url
      || !proxyAuthURL
      || !sessionDomainReaches(proxyAuthURL.hostname)
      || !(await getProxyAuthWithCache(proxyauth_url))) {
      logger({
        level: 'error',
        message: 'Invalid proxyauth_url query parameter in ProxyAuth callback.',
        errors: [{
          message: 'An invalid proxyauth_url parameter was provided to the proxy auth callback endpoint.',
        }],
      })
      res.status(400).send({ message: 'Invalid proxyauth_url query parameter in ProxyAuth callback.' })
      return
    }

    res.redirect(proxyAuthURL.href)
    return
  })

router.use('/public', publicRouter)

router.use('/auth', authRouter)

router.use('/interaction', interactionRouter)

router.use('/user', userRouter)

router.use('/admin', adminRouter)

// API route was not found
router.use((_req, res) => {
  res.sendStatus(404)
  res.end()
})
