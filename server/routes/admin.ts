import { Router, type Response } from 'express'
import { db, rollback } from '../db/db'
import {
  endUserSessions, isProviderClaimsDesynced, isOIDCProviderError, provider, resetProvider,
} from '../oidc/provider'
import { clientUpsertValidator, type ClientUpsert } from '@shared/api-request/admin/ClientUpsert'
import type { User } from '@shared/db/User'
import { randomBytes, randomUUID } from 'crypto'
import { removeClient, upsertClient } from '../db/client'
import type { UserGroup, Group, InvitationGroup, ProxyAuthGroup } from '@shared/db/Group'
import { groupUpsertValidator } from '@shared/api-request/admin/GroupUpsert'
import { customClaimUpsertValidator } from '@shared/api-request/admin/CustomClaimUpsert'
import { ADMIN_GROUP, PROTECTED_CLAIMS_SET, TTLs } from '@shared/constants'
import { userUpdateValidator } from '@shared/api-request/admin/UserUpdate'
import { getUserById, getUsers } from '../db/user'
import { createExpiration, mergeKeys } from '../db/util'
import { getInvitationDetails, getInvitations } from '../db/invitations'
import type { Invitation } from '@shared/db/Invitation'
import { invitationUpsertValidator } from '@shared/api-request/admin/InvitationUpsert'
import type { UsersResponse } from '@shared/api-response/admin/UsersResponse'
import { sendApproved, sendInvitation, sendPasswordReset, sendTestNotification, SMTP_VERIFIED } from '../util/email'
import type { GroupDetails } from '@shared/api-response/admin/GroupDetails'
import type { ProxyAuth } from '@shared/db/ProxyAuth'
import { urlFromWildcardHref } from '@shared/url'
import type { ProxyAuthResponse } from '@shared/api-response/admin/ProxyAuthResponse'
import { proxyAuthUpsertValidator } from '@shared/api-request/admin/ProxyAuthUpsert'
import { getProxyAuth, getProxyAuths } from '../db/proxyAuth'
import type { PasswordResetUser } from '@shared/api-response/admin/PasswordResetUser'
import type { PasswordResetsResponse } from '@shared/api-response/admin/PasswordResetsResponse'
import type { PasswordReset } from '@shared/db/PasswordReset'
import { passwordResetCreateValidator } from '@shared/api-request/admin/PasswordResetCreate'
import type { EmailLog } from '@shared/db/EmailLog'
import appConfig from '../util/config'
import type { EmailsResponse } from '@shared/api-response/admin/EmailsResponse'
import type { OIDCPayload } from '@shared/db/OIDCPayload'
import type { ClientResponse, ClientLogoResponse } from '@shared/api-response/ClientResponse'
import { logger } from '../util/logger'
import { createPasswordReset } from '../db/passwordReset'
import { zodValidate } from '../util/zodValidate'
import zod from 'zod'
import { checkAdmin, checkCanLogin } from '../util/authMiddleware'
import type { AdminConfig } from '@shared/api-response/admin/AdminConfig'
import type { IncomingMessage } from 'http'
import { TABLES } from '@shared/db'
import type { TOTP } from '@shared/db/TOTP'
import { deleteRecoveryCodes } from '../db/recoveryCode'
import type { CustomClaim, GroupCustomClaim, InvitationCustomClaim, UserCustomClaim } from '@shared/db/CustomClaim'
import { getCustomClaimDetails, getCustomClaimsRecords, getGroupsCustomClaims } from '../db/claims'
import type { ClientMetadata } from 'oidc-provider'
import type { CustomClaimDetails } from '@shared/api-response/admin/CustomClaimDetails'
import type { DeepWritable } from '@shared/utils'
import { deleteClientLogo, replaceClientLogo } from '../db/client'
import { getUploadedAssetWebUrl } from '../db/uploaded'
import { getClientLogoUploadedAsset, getClient, getClients } from '../db/client_get'
import { deleteInvitationAvatar, deleteUserAvatar, getAvatarUrl, replaceInvitationAvatar, replaceUserAvatar } from '../db/avatar'
import { imageUpload, InvalidImageError, normalizeUploadedImage } from '../util/uploadedImage'
import type { AvatarResponse } from '@shared/api-response/AvatarResponse'

export const adminRouter = Router()

adminRouter.use(checkCanLogin, checkAdmin)

adminRouter.get('/client/:client_id/logo',
  zodValidate({ params: { client_id: zod.string() } }),
  async (req, res) => {
    const logo = await getClientLogoUploadedAsset(req.params.client_id)
    if (!logo) {
      res.sendStatus(404)
      return
    }
    res.send({
      url: getUploadedAssetWebUrl(logo.filePath),
      uploadedHash: logo.contentHash,
    } satisfies ClientLogoResponse)
  },
)

adminRouter.post('/client/:client_id/logo',
  zodValidate({ params: { client_id: zod.string() } }),
  ...imageUpload('logo', 'admin'),
  async (req, res) => {
    const client = await getClient(req.params.client_id)
    if (!client || client.declared) {
      res.sendStatus(client ? 400 : 404)
      return
    }
    if (!req.file) {
      res.status(400).send({ message: 'Logo file is required.' })
      return
    }

    let normalizedLogo: { buffer: Buffer, extension: string }
    try {
      normalizedLogo = await normalizeUploadedImage(req.file.buffer)
    } catch {
      res.status(400).send({ message: 'Logo must be a valid, single-frame PNG, JPEG, or WebP image within the supported dimensions.' })
      return
    }
    await replaceClientLogo(client.client_id, normalizedLogo.buffer, normalizedLogo.extension)
    res.send()
  })

adminRouter.delete('/client/:client_id/logo',
  zodValidate({ params: { client_id: zod.string() } }),
  async (req, res) => {
    const client = await getClient(req.params.client_id)
    if (!client || client.declared) {
      res.sendStatus(client ? 400 : 404)
      return
    }
    await deleteClientLogo(client.client_id)
    const fallbackLogoUrl = client.external_logo_uri ?? client.logo_uri ?? null
    res.send({ logo_uri: fallbackLogoUrl, external_logo_uri: fallbackLogoUrl, uploaded_logo: null })
  })

adminRouter.post('/user/:id/avatar',
  zodValidate({ params: { id: zod.uuidv4() } }),
  ...imageUpload('avatar', 'admin'),
  async (req, res) => {
    const user = await db().table<User>(TABLES.USER).select('id').where({ id: req.params.id }).first()
    if (!user) {
      res.sendStatus(404)
      return
    }
    if (!req.file) {
      res.status(400).send({ message: 'file is required.' })
      return
    }

    let image: { buffer: Buffer, extension: string }
    try {
      image = await normalizeUploadedImage(req.file.buffer)
    } catch (e) {
      if (e instanceof InvalidImageError) {
        res.status(400).send({ message: e.message + ' Please upload a valid image file (PNG, JPEG, or WebP)' })
        return
      }
      res.status(500).send({ message: 'An error occurred while processing the image.' })
      return
    }
    const asset = await replaceUserAvatar(user.id, image.buffer, image.extension)
    res.send({ avatarUrl: getAvatarUrl(asset) } satisfies AvatarResponse)
  })

adminRouter.delete('/user/:id/avatar',
  zodValidate({ params: { id: zod.uuidv4() } }),
  async (req, res) => {
    const user = await db().table<User>(TABLES.USER).select('id').where({ id: req.params.id }).first()
    if (!user) {
      res.sendStatus(404)
      return
    }
    await deleteUserAvatar(user.id)
    res.send()
  })

adminRouter.post('/invitation/:id/avatar',
  zodValidate({ params: { id: zod.uuidv4() } }),
  ...imageUpload('avatar', 'admin'),
  async (req, res) => {
    const invitation = await db().table<Invitation>(TABLES.INVITATION).where({ id: req.params.id })
      .andWhere('expiresAt', '>=', new Date()).first()
    if (!invitation) {
      res.sendStatus(404)
      return
    }
    if (!req.file) {
      res.status(400).send({ message: 'file is required.' })
      return
    }

    let image: { buffer: Buffer, extension: string }
    try {
      image = await normalizeUploadedImage(req.file.buffer)
    } catch (e) {
      if (e instanceof InvalidImageError) {
        res.status(400).send({ message: e.message + ' Please upload a valid image file (PNG, JPEG, or WebP)' })
        return
      }
      res.status(500).send({ message: 'An error occurred while processing the image.' })
      return
    }
    const asset = await replaceInvitationAvatar(invitation.id, image.buffer, image.extension)
    res.send({ avatarUrl: getAvatarUrl(asset) } satisfies AvatarResponse)
  })

adminRouter.delete('/invitation/:id/avatar',
  zodValidate({ params: { id: zod.uuidv4() } }),
  async (req, res) => {
    const invitation = await db().table<Invitation>(TABLES.INVITATION).where({ id: req.params.id })
      .andWhere('expiresAt', '>=', new Date()).first()
    if (!invitation) {
      res.sendStatus(404)
      return
    }
    await deleteInvitationAvatar(invitation.id)
    res.send()
  })

adminRouter.get('/config', async (_req, res) => {
  const defaultGroupsWithClaims = await getGroupsCustomClaims(
    await db().table<Group>(TABLES.GROUP).select('id', 'name', 'mfaRequired').where({ autoAssign: true }))
  res.send({
    defaultUserExpireDuration: appConfig.DEFAULT_USER_EXPIRES_IN,
    defaultGroups: defaultGroupsWithClaims,
  } satisfies AdminConfig)
})

adminRouter.get('/clients', async (_req, res) => {
  const clients = await getClients()
  res.send(clients satisfies ClientResponse[])
})

adminRouter.get('/client/:client_id',
  zodValidate({
    params: { client_id: zod.string() },
  }), async (req, res) => {
    const { client_id } = req.params
    const client = await getClient(client_id)
    if (client) {
      res.send(client satisfies ClientResponse)
    } else {
      res.sendStatus(404)
      return
    }
  })

/**
 * Because client_id is primary and user-defined,
 * POST must always create a new client and PATCH must update an existing client
 */

async function upsertClientController(isCreate: boolean,
  req: IncomingMessage,
  res: Response,
  clientUpsert: ClientUpsert,
  reqUser: Pick<User, 'id'>) {
  if (clientUpsert.client_id === 'proxyauth_internal_client' || clientUpsert.client_id === 'auth_internal_client') {
    res.status(400).send({ message: 'client_id is reserved.' })
    return
  }

  if (clientUpsert.client_secret == null && clientUpsert.token_endpoint_auth_method !== 'none') {
    res.status(400).send({ message: `client_secret is required when token_endpoint_auth_method is not 'None (Public)'.` })
    return
  }

  try {
    // check that existing client does not exist with client_id
    const existingClient = await getClient(clientUpsert.client_id)
    if (isCreate && existingClient) {
      res.sendStatus(409)
      return
    } else if (!isCreate && !existingClient) {
      res.sendStatus(404)
      return
    }

    const { groups, post_logout_redirect_uri, ...rest } = clientUpsert
    const clientMetadata: DeepWritable<ClientMetadata> & typeof rest = rest

    clientMetadata.post_logout_redirect_uris = post_logout_redirect_uri ? [post_logout_redirect_uri] : []

    // determine proper Application Type
    let hasHttpProtocol = false
    let hasCustomProtocol = false
    for (const uri of clientMetadata.redirect_uris) {
      const protocol = urlFromWildcardHref(uri)?.protocol
      hasHttpProtocol ||= protocol === 'http:'
      hasCustomProtocol ||= (protocol !== 'http:' && protocol !== 'https:')
    }
    if (hasCustomProtocol && hasHttpProtocol) {
      res.sendStatus(400)
      return
    }
    clientMetadata.application_type = hasCustomProtocol ? 'native' : 'web'

    await upsertClient(clientMetadata, groups, reqUser, provider().createContext(req, res))
    res.send()
  } catch (e) {
    if (isOIDCProviderError(e)) {
      await rollback() // still rollback any db changes
      res.status(400).send({ message: e.error_description })
      return
    } else {
      throw e
    }
  }
}

adminRouter.post('/client',
  zodValidate(
    { body: clientUpsertValidator }),
  async (req, res) => {
    if (!req.user) {
      res.sendStatus(500)
      return
    }

    await upsertClientController(true, req, res, req.body, req.user)
  })

adminRouter.patch('/client',
  zodValidate(
    { body: clientUpsertValidator }),
  async (req, res) => {
    if (!req.user) {
      res.sendStatus(500)
      return
    }

    await upsertClientController(false, req, res, req.body, req.user)
  })

adminRouter.delete('/client/:client_id',
  zodValidate({
    params: { client_id: zod.string() },
  }), async (req, res) => {
    const { client_id } = req.params
    const client = await getClient(client_id)
    if (!client) {
      res.sendStatus(404)
      return
    }
    await removeClient(client_id)
    res.send()
  })

adminRouter.get('/custom_claims', async (_req, res) => {
  const claims = await getCustomClaimsRecords()
  res.send(claims satisfies CustomClaim[])
})

adminRouter.get('/custom_claim/:id',
  zodValidate({
    params: { id: zod.uuidv4() },
  }),
  async (req, res) => {
    const { id } = req.params
    const customClaim = await getCustomClaimDetails(id)
    if (!customClaim) {
      res.sendStatus(404)
      return
    }

    res.send(customClaim satisfies CustomClaimDetails)
  })

adminRouter.post('/custom_claim',
  zodValidate({ body: customClaimUpsertValidator }),
  async (req, res) => {
    const { id, claim, users, groups, invitations } = req.body

    if (PROTECTED_CLAIMS_SET.has(claim)) {
      res.status(400).send({ message: 'Custom claim is reserved.' })
      return
    }

    const existingClaim = await db().table<CustomClaim>(TABLES.CUSTOM_CLAIM).where({ claim }).first()
    if (existingClaim && existingClaim.id !== id) {
      res.status(409).send({ message: 'Custom claim already exists.' })
      return
    }

    const claimId = id ?? randomUUID()
    const customClaim: CustomClaim = {
      id: claimId,
      claim,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    await db().table<CustomClaim>(TABLES.CUSTOM_CLAIM).insert(customClaim).onConflict(['claim']).merge(mergeKeys(customClaim))

    // Update related records for users, groups, and invitations
    const userCustomClaims: UserCustomClaim[] = users.map((u) => {
      return {
        id: randomUUID(),
        claimId,
        userId: u.id,
        value: u.value,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (userCustomClaims[0]) {
      await db().table<UserCustomClaim>(TABLES.USER_CUSTOM_CLAIM).insert(userCustomClaims)
        .onConflict(['claimId', 'userId']).merge(mergeKeys(userCustomClaims[0]))
    }
    await db().table<UserCustomClaim>(TABLES.USER_CUSTOM_CLAIM).delete()
      .where({ claimId }).and.whereNotIn('userId', users.map(u => u.id))

    const groupCustomClaims: GroupCustomClaim[] = groups.map((g) => {
      return {
        id: randomUUID(),
        claimId,
        groupId: g.id,
        value: g.value,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (groupCustomClaims[0]) {
      await db().table<GroupCustomClaim>(TABLES.GROUP_CUSTOM_CLAIM).insert(groupCustomClaims)
        .onConflict(['claimId', 'groupId']).merge(mergeKeys(groupCustomClaims[0]))
    }
    await db().table<GroupCustomClaim>(TABLES.GROUP_CUSTOM_CLAIM).delete()
      .where({ claimId }).and.whereNotIn('groupId', groups.map(g => g.id))

    const invitationCustomClaims: InvitationCustomClaim[] = invitations.map((i) => {
      return {
        id: randomUUID(),
        claimId,
        invitationId: i.id,
        value: i.value,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (invitationCustomClaims[0]) {
      await db().table<InvitationCustomClaim>(TABLES.INVITATION_CUSTOM_CLAIM).insert(invitationCustomClaims)
        .onConflict(['claimId', 'invitationId']).merge(mergeKeys(invitationCustomClaims[0]))
    }
    await db().table<InvitationCustomClaim>(TABLES.INVITATION_CUSTOM_CLAIM).delete()
      .where({ claimId }).and.whereNotIn('invitationId', invitations.map(i => i.id))

    if (await isProviderClaimsDesynced()) {
      await resetProvider()
    }

    res.send({ id: claimId })
  })

adminRouter.delete('/custom_claim/:id',
  zodValidate({
    params: { id: zod.uuidv4() },
  }),
  async (req, res) => {
    const { id } = req.params
    const customClaim = await db().table<CustomClaim>(TABLES.CUSTOM_CLAIM).where({ id }).first()
    if (!customClaim) {
      res.sendStatus(404)
      return
    }
    await db().table<CustomClaim>(TABLES.CUSTOM_CLAIM).where({ id }).delete()
    res.send()
  })

adminRouter.get('/proxyauths', async (_req, res) => {
  const proxyauths = await getProxyAuths()
  res.send(proxyauths)
})

adminRouter.get('/proxyauth/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params
    const proxyauth = await getProxyAuth(id)

    if (!proxyauth) {
      res.sendStatus(404)
      return
    }

    const response: ProxyAuthResponse = {
      ...proxyauth,
      groups: (await db().select('name')
        .table<Group>(TABLES.GROUP)
        .innerJoin<ProxyAuthGroup>(TABLES.PROXY_AUTH_GROUP, 'proxy_auth_group.groupId', 'group.id')
        .where({ proxyAuthId: proxyauth.id }).orderBy(db().ref('name').withSchema(TABLES.GROUP), 'asc')).map(v => v.name),
    }

    res.send(response)
  })

adminRouter.post('/proxyauth',
  zodValidate({ body: proxyAuthUpsertValidator }), async (req, res) => {
    const user = req.user
    if (!user) {
      res.sendStatus(500)
      return
    }

    const { id, domain, mfaRequired, maxSessionLength, groups } = req.body

    // Check for domain conflict
    const conflicting = await db().select()
      .table<ProxyAuth>(TABLES.PROXY_AUTH)
      .whereRaw('lower("domain") = lower(?)', [domain])
      .first()
    if (conflicting && conflicting.id !== id) {
      res.sendStatus(409)
      return
    }

    const proxyAuthId = id ?? randomUUID()

    const proxyAuth: ProxyAuth = {
      id: proxyAuthId,
      domain,
      mfaRequired,
      maxSessionLength: maxSessionLength ?? null,
      createdBy: user.id,
      updatedBy: user.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    }

    await db().table<ProxyAuth>(TABLES.PROXY_AUTH).insert(proxyAuth).onConflict(['id']).merge(mergeKeys(proxyAuth))

    const proxyAuthGroups: ProxyAuthGroup[] = (await db().select().table<Group>(TABLES.GROUP).whereIn('name', groups)).map((g) => {
      return {
        proxyAuthId: proxyAuthId,
        groupId: g.id,
        createdBy: user.id,
        updatedBy: user.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })

    if (proxyAuthGroups[0]) {
      await db().table<ProxyAuthGroup>(TABLES.PROXY_AUTH_GROUP).insert(proxyAuthGroups)
        .onConflict(['groupId', 'proxyAuthId']).merge(mergeKeys(proxyAuthGroups[0]))
    }

    await db().table<ProxyAuthGroup>(TABLES.PROXY_AUTH_GROUP).delete()
      .where({ proxyAuthId: proxyAuthId }).and
      .whereNotIn('groupId', proxyAuthGroups.map(g => g.groupId))

    res.send(await getProxyAuth(proxyAuthId))
  })

adminRouter.delete('/proxyauth/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params

    await db().table<ProxyAuth>(TABLES.PROXY_AUTH).delete().where({ id })

    res.send()
  })

adminRouter.get('/users',
  zodValidate({
    query: {
      page: zod.coerce.number<string>().int().min(0),
      pageSize: zod.coerce.number<string>().int().min(1),
      searchTerm: zod.string().trim().optional(),
      sortActive: zod.enum(['username', 'email', 'emailVerified', 'approved', 'expiresAt', 'createdAt']).optional(),
      sortDirection: zod.enum(['asc', 'desc', '']).optional(),
    },
  }), async (req, res) => {
    const { page, pageSize, searchTerm, sortActive, sortDirection } = req.query

    const result = await getUsers({
      page,
      pageSize,
      searchTerm,
      sortActive,
      sortDirection,
    })
    res.send(result satisfies UsersResponse)
  })

adminRouter.get('/user/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params
    const user = await getUserById(id)
    if (!user) {
      res.sendStatus(404)
      return
    }

    res.send(user)
  })

adminRouter.patch('/user',
  zodValidate({ body: userUpdateValidator }), async (req, res) => {
    const currentUser = req.user
    if (!currentUser) {
      res.sendStatus(500)
      return
    }

    const userUpdate = req.body
    const { groups: userGroupNames, customClaims: userCustomClaims, ...user } = userUpdate

    // Validate user custom claims
    // check if any claims are protected
    if (userCustomClaims.some(c => PROTECTED_CLAIMS_SET.has(c.claim))) {
      res.status(400).send({ message: 'A custom claim is reserved.' })
      return
    }

    const uniqueCustomClaims = new Set(userCustomClaims.map(c => c.claim))

    // make sure no duplicate claims
    if (uniqueCustomClaims.size !== userCustomClaims.length) {
      res.status(400).send({ message: 'Duplicate custom claims are not allowed.' })
      return
    }

    const existingUser = await db().table<User>(TABLES.USER).where({ id: userUpdate.id }).first()
    if (!existingUser) {
      res.sendStatus(404)
      return
    }
    const groups: Group[] = await db().select().table<Group>(TABLES.GROUP).whereIn('name', userGroupNames.map(g => g.name))
    if (groups.length !== userGroupNames.length) {
      res.sendStatus(400)
      return
    }

    const ucount = await db().table<User>(TABLES.USER).update({ ...user, updatedAt: new Date() }).where({ id: userUpdate.id })

    if (!ucount) {
      res.sendStatus(404)
      return
    }

    // If MFA was required before and is now being disabled, remove the users TOTPs and recovery codes
    if (existingUser.mfaRequired && !userUpdate.mfaRequired) {
      await db().table<TOTP>(TABLES.TOTP).delete().where({ userId: userUpdate.id })
      await deleteRecoveryCodes(userUpdate.id)
    }

    // Update groups
    const userGroups: UserGroup[] = groups.map((g) => {
      return {
        groupId: g.id,
        userId: userUpdate.id,
        createdBy: currentUser.id,
        updatedBy: currentUser.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })

    if (userGroups[0]) {
      await db().table<UserGroup>(TABLES.USER_GROUP).insert(userGroups)
        .onConflict(['groupId', 'userId']).merge(mergeKeys(userGroups[0]))
    }

    await db().table<UserGroup>(TABLES.USER_GROUP).delete()
      .where({ userId: userUpdate.id }).and
      .whereNotIn('groupId', userGroups.map(g => g.groupId))

    // Sync Custom Claims.
    // We are going to do some confusing stuff here so that custom claims do not have to be managed
    // manually in the webUI but just ***magically*** appear when they are added to a user
    // Make sure all the custom claims the user wants exist
    let customClaims: CustomClaim[] = userCustomClaims.map((c) => {
      return {
        id: randomUUID(),
        claim: c.claim,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (customClaims[0]) {
      customClaims = await db().table<CustomClaim>(TABLES.CUSTOM_CLAIM).insert(customClaims)
        .onConflict(['claim']).merge(mergeKeys(customClaims[0])).returning('*')
    }

    // Delete any user custom claims not present in new custom claims payload
    await db().table<UserCustomClaim>(TABLES.USER_CUSTOM_CLAIM).delete()
      .where({ userId: userUpdate.id }).and
      .whereNotIn('claimId', customClaims.map(c => c.id))

    // Upsert provided user custom claims into user custom claims table
    const upsertUserCustomClaims: UserCustomClaim[] = userCustomClaims.map((c) => {
      const matchingClaim = customClaims.find(cc => cc.claim === c.claim)
      if (!matchingClaim) {
        throw new Error('Matching claim for user custom claim could not be found!')
      }
      return {
        id: randomUUID(),
        userId: userUpdate.id,
        claimId: matchingClaim.id,
        value: c.value,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (upsertUserCustomClaims[0]) {
      await db().table<UserCustomClaim>(TABLES.USER_CUSTOM_CLAIM).insert(upsertUserCustomClaims)
        .onConflict(['claimId', 'userId']).merge(mergeKeys(upsertUserCustomClaims[0]))
    }

    // Check if all custom claims matches current provider claims, update if not
    if (await isProviderClaimsDesynced()) {
      await resetProvider()
    }

    if (SMTP_VERIFIED && appConfig.SIGNUP_REQUIRES_APPROVAL && !existingUser.approved && userUpdate.approved && userUpdate.email) {
      const userApprovedEmail = await db().table<EmailLog>(TABLES.EMAIL_LOG)
        .where({ type: 'approved', toUser: userUpdate.id }).first()
      if (!userApprovedEmail) {
        // Only sent approved email to users that have never received one before
        try {
          await sendApproved(userUpdate, userUpdate.email)
        } catch (e) {
          logger({
            level: 'error',
            message: 'Error occurred while sending approved email.',
            errors: e instanceof Error ? [e] : [{ message: String(e) }],
          })
        }
      }
    }

    res.send()
  })

adminRouter.delete('/user/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const currentUser = req.user
    if (!currentUser) {
      res.sendStatus(500)
      return
    }

    const { id } = req.params

    if (currentUser.id === id) {
      res.sendStatus(400)
      return
    }

    await endUserSessions(id)
    await deleteUserAvatar(id)
    const count = await db().table<User>(TABLES.USER).delete().where({ id })
    await db().table<OIDCPayload>(TABLES.OIDC_PAYLOADS).delete().where({ accountId: id })

    if (!count) {
      res.sendStatus(404)
      return
    }

    res.send()
  })

adminRouter.post('/user/signout/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const currentUser = req.user
    if (!currentUser) {
      res.sendStatus(500)
      return
    }

    const { id } = req.params

    if (currentUser.id === id) {
      res.sendStatus(400)
      return
    }

    await endUserSessions(id)

    res.send()
  })

adminRouter.patch('/users/approve',
  zodValidate({
    body: {
      users: zod.array(zod.uuidv4()),
    },
  }), async (req, res) => {
    const { users } = req.body

    if (!users.length) {
      // nothing to do
      res.send()
      return
    }

    await db().table<User>(TABLES.USER).update({ approved: true }).whereIn('id', users)

    const usersWithEmail = await db().select('id', 'email', 'name', 'username').table<User>(TABLES.USER).whereIn('id', users)
    const userApprovedSent = await db().select().table<EmailLog>(TABLES.EMAIL_LOG).where({ type: 'approved' })
      .and.whereIn('toUser', users)

    for (const user of usersWithEmail) {
      // Only sent approved email to users that have never received one before
      if (SMTP_VERIFIED && appConfig.SIGNUP_REQUIRES_APPROVAL && user.email && !userApprovedSent.some(e => e.toUser === user.id)) {
        try {
          await sendApproved(user, user.email)
        } catch (e) {
          logger({
            level: 'error',
            message: 'Error occurred while sending approved email.',
            errors: e instanceof Error ? [e] : [{ message: String(e) }],
          })
        }
      }
    }

    res.send()
  })

adminRouter.post('/users/delete',
  zodValidate({
    body: {
      users: zod.array(zod.uuidv4()),
    },
  }), async (req, res) => {
    const currentUser = req.user
    if (!currentUser) {
      res.sendStatus(500)
      return
    }

    const { users } = req.body

    if (!users.length) {
      // nothing to do
      res.send()
      return
    }

    // Don't delete yourself
    if (users.some(id => id === currentUser.id)) {
      res.sendStatus(400)
      return
    }

    for (const userId of users) {
      await endUserSessions(userId)
      await deleteUserAvatar(userId)
    }
    const count = await db().table<User>(TABLES.USER).delete().whereIn('id', users)
    await db().table<OIDCPayload>(TABLES.OIDC_PAYLOADS).delete().whereIn('accountId', users)

    if (!count) {
      res.sendStatus(404)
      return
    }

    res.send()
  })

adminRouter.get('/groups', async (_req, res) => {
  const groups = await db().select().table<Group>(TABLES.GROUP).orderBy(db().ref('createdAt').withSchema(TABLES.GROUP), 'asc')
  res.send(groups)
})

adminRouter.get('/group/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params
    const group = await db().select().table<Group>(TABLES.GROUP).where({ id }).first()

    if (!group) {
      res.sendStatus(404)
      return
    }

    const groupWithMeta: GroupDetails = {
      ...group,
      users: await db().select('id', 'username')
        .table<User>(TABLES.USER)
        .innerJoin<UserGroup>(TABLES.USER_GROUP, 'user_group.userId', 'user.id')
        .where({ groupId: group.id }).orderBy(db().ref('username').withSchema(TABLES.USER), 'asc'),
      customClaims: await db().select('claim', 'value')
        .table<CustomClaim>(TABLES.CUSTOM_CLAIM)
        .innerJoin<GroupCustomClaim>(TABLES.GROUP_CUSTOM_CLAIM, 'group_custom_claim.claimId', 'custom_claim.id')
        .where({ groupId: group.id }).orderBy(db().ref('claim').withSchema(TABLES.CUSTOM_CLAIM), 'asc'),
    }

    res.send(groupWithMeta satisfies GroupDetails)
  })

adminRouter.post('/group',
  zodValidate({ body: groupUpsertValidator }), async (req, res) => {
    const currentUser = req.user
    if (!currentUser) {
      res.sendStatus(500)
      return
    }

    const { id, name, mfaRequired, autoAssign, users, customClaims: groupCustomClaims } = req.body

    // Check for name conflict
    const conflictingGroup = await db().select()
      .table<Group>(TABLES.GROUP)
      .whereRaw('lower("name") = lower(?)', [name])
      .first()
    if (conflictingGroup && conflictingGroup.id !== id) {
      res.sendStatus(409)
      return
    }

    // Validate group custom claims
    // check if any claims are protected
    if (groupCustomClaims.some(c => PROTECTED_CLAIMS_SET.has(c.claim))) {
      res.status(400).send({ message: 'A custom claim is reserved.' })
      return
    }

    const uniqueCustomClaims = new Set(groupCustomClaims.map(c => c.claim))

    // make sure no duplicate claims
    if (uniqueCustomClaims.size !== groupCustomClaims.length) {
      res.status(400).send({ message: 'Duplicate custom claims are not allowed.' })
      return
    }

    const groupId = id ?? randomUUID()

    // Admin group has special checks
    if (name.toLowerCase() === ADMIN_GROUP.toLowerCase()) {
      // If this IS the ADMIN_GROUP, there should always be at least one user
      if (!users.length) {
        res.sendStatus(400)
        return
      }

      // Admin group cannot be auto-assigned
      if (autoAssign) {
        res.sendStatus(400)
        return
      }
    }

    const group: Group = {
      id: groupId,
      name,
      mfaRequired,
      autoAssign,
      createdBy: currentUser.id,
      updatedBy: currentUser.id,
      createdAt: new Date(),
      updatedAt: new Date(),
    }

    await db().table<Group>(TABLES.GROUP).insert(group).onConflict(['id']).merge(mergeKeys(group))

    const userGroups: UserGroup[] = users.map((u) => {
      return {
        userId: u.id,
        groupId: groupId,
        createdBy: currentUser.id,
        updatedBy: currentUser.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })

    if (userGroups[0]) {
      await db().table<UserGroup>(TABLES.USER_GROUP).insert(userGroups)
        .onConflict(['groupId', 'userId']).merge(mergeKeys(userGroups[0]))
    }

    await db().table<UserGroup>(TABLES.USER_GROUP).delete()
      .where({ groupId: groupId }).and
      .whereNotIn('userId', userGroups.map(g => g.userId))

    // Sync Group Custom Claims. This is similar to the user custom claims sync above, but for groups instead of users
    // Make sure all the custom claims the group wants exist
    let customClaims: CustomClaim[] = groupCustomClaims.map((c) => {
      return {
        id: randomUUID(),
        claim: c.claim,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (customClaims[0]) {
      customClaims = await db().table<CustomClaim>(TABLES.CUSTOM_CLAIM).insert(customClaims)
        .onConflict(['claim']).merge(mergeKeys(customClaims[0])).returning('*')
    }

    // Delete any group custom claims not present in new custom claims payload
    await db().table<GroupCustomClaim>(TABLES.GROUP_CUSTOM_CLAIM).delete()
      .where({ groupId: groupId }).and
      .whereNotIn('claimId', customClaims.map(c => c.id))

    // Upsert provided group custom claims into group custom claims table
    const upsertGroupCustomClaims: GroupCustomClaim[] = groupCustomClaims.map((c) => {
      const matchingClaim = customClaims.find(cc => cc.claim === c.claim)
      if (!matchingClaim) {
        throw new Error('Matching claim for group custom claim could not be found!')
      }
      return {
        id: randomUUID(),
        groupId: groupId,
        claimId: matchingClaim.id,
        value: c.value,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (upsertGroupCustomClaims[0]) {
      await db().table<GroupCustomClaim>(TABLES.GROUP_CUSTOM_CLAIM).insert(upsertGroupCustomClaims)
        .onConflict(['claimId', 'groupId']).merge(mergeKeys(upsertGroupCustomClaims[0]))
    }

    // Check if all custom claims matches current provider claims, update if not
    if (await isProviderClaimsDesynced()) {
      await resetProvider()
    }

    res.send({ id: groupId })
  })

adminRouter.delete('/group/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params

    const group = await db().select().table<Group>(TABLES.GROUP).where({ id }).first()
    // Do not delete the admin group
    if (group?.name.toLowerCase() === ADMIN_GROUP.toLowerCase()) {
      res.sendStatus(400)
      return
    }

    await db().table<Group>(TABLES.GROUP).delete().where({ id })

    res.send()
  })

adminRouter.get('/invitations', async (_req, res) => {
  const invitations: Invitation[] = await getInvitations()
  res.send(invitations)
})

adminRouter.get('/invitation/:id',
  zodValidate({
    params: { id: zod.uuidv4() },
  }), async (req, res) => {
    const { id } = req.params
    const invitation = await getInvitationDetails(id)
    if (!invitation) {
      res.sendStatus(404)
      return
    }
    res.send(invitation)
  })

adminRouter.post('/invitation',
  zodValidate({ body: invitationUpsertValidator }), async (req, res) => {
    const currentUser = req.user
    if (!currentUser) {
      res.sendStatus(500)
      return
    }

    const invitationUpsert = req.body
    const { groups, customClaims: invitationCustomClaims, ...invitationData } = invitationUpsert

    // Validate custom claims
    // check if any claims are protected
    if (invitationCustomClaims.some(c => PROTECTED_CLAIMS_SET.has(c.claim))) {
      res.status(400).send({ message: 'A custom claim is reserved.' })
      return
    }

    const id = invitationData.id ?? randomUUID()

    if (invitationData.id) {
      // update
      await db().table<Invitation>(TABLES.INVITATION).update({
        ...invitationData,
        updatedBy: currentUser.id,
        updatedAt: new Date(),
      }).where({ id: invitationData.id })
    } else {
      // insert
      await db().table<Invitation>(TABLES.INVITATION).insert({
        ...invitationData,
        id,
        challenge: randomBytes(24).toString('base64url'),
        createdBy: currentUser.id,
        updatedBy: currentUser.id,
        createdAt: new Date(),
        updatedAt: new Date(),
        expiresAt: createExpiration(TTLs.INVITATION),
      })
    }

    const invitationGroups: InvitationGroup[] = (await db().select().table<Group>(TABLES.GROUP).whereIn('name', groups.map(g => g.name)))
      .map((g) => {
        return {
          groupId: g.id,
          invitationId: id,
          createdBy: currentUser.id,
          updatedBy: currentUser.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
      })

    if (invitationGroups[0]) {
      await db().table<InvitationGroup>(TABLES.INVITATION_GROUP).insert(invitationGroups)
        .onConflict(['groupId', 'invitationId']).merge(mergeKeys(invitationGroups[0]))
    }
    await db().table<InvitationGroup>(TABLES.INVITATION_GROUP).delete()
      .where({ invitationId: id }).and
      .whereNotIn('groupId', invitationGroups.map(g => g.groupId))

    // Sync Invitation Custom Claims. This is similar to the user custom claims sync above, but for invitations instead of users
    // Make sure all the custom claims the invitation wants exist
    let customClaims: CustomClaim[] = invitationCustomClaims.map((c) => {
      return {
        id: randomUUID(),
        claim: c.claim,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (customClaims[0]) {
      customClaims = await db().table<CustomClaim>(TABLES.CUSTOM_CLAIM).insert(customClaims)
        .onConflict(['claim']).merge(mergeKeys(customClaims[0])).returning('*')
    }

    // Delete any invitation custom claims not present in new custom claims payload
    await db().table<InvitationCustomClaim>(TABLES.INVITATION_CUSTOM_CLAIM).delete()
      .where({ invitationId: id }).and
      .whereNotIn('claimId', customClaims.map(c => c.id))

    // Upsert provided invitation custom claims into invitation custom claims table
    const upsertInvitationCustomClaims: InvitationCustomClaim[] = invitationCustomClaims.map((c) => {
      const matchingClaim = customClaims.find(cc => cc.claim === c.claim)
      if (!matchingClaim) {
        throw new Error('Matching claim for invitation custom claim could not be found!')
      }
      return {
        id: randomUUID(),
        invitationId: id,
        claimId: matchingClaim.id,
        value: c.value,
        createdAt: new Date(),
        updatedAt: new Date(),
      }
    })
    if (upsertInvitationCustomClaims[0]) {
      await db().table<InvitationCustomClaim>(TABLES.INVITATION_CUSTOM_CLAIM).insert(upsertInvitationCustomClaims)
        .onConflict(['claimId', 'invitationId']).merge(mergeKeys(upsertInvitationCustomClaims[0]))
    }

    // Check if all custom claims matches current provider claims, update if not
    if (await isProviderClaimsDesynced()) {
      await resetProvider()
    }

    const invitation = await getInvitationDetails(id)
    res.send(invitation)
  })

adminRouter.delete('/invitation/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params

    await deleteInvitationAvatar(id)
    const count = await db().table<Invitation>(TABLES.INVITATION).delete().where({ id })

    if (!count) {
      res.sendStatus(404)
      return
    }

    res.send()
  })

adminRouter.post('/send_invitation/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params
    const invitation = await getInvitationDetails(id)

    if (!invitation) {
      res.sendStatus(404)
      return
    }

    if (!invitation.email) {
      res.sendStatus(400)
      return
    }

    await sendInvitation(invitation, invitation.email)
    res.send()
  })

adminRouter.get('/passwordresets',
  zodValidate({
    query: {
      page: zod.coerce.number<string>().int().min(0),
      pageSize: zod.coerce.number<string>().int().min(1),
      sortActive: zod.enum(['username', 'expiresAt']).optional(),
      sortDirection: zod.enum(['asc', 'desc', '']).optional(),
    },
  }), async (req, res) => {
    const { page, pageSize, sortActive, sortDirection } = req.query

    const passwordResetsModel = db().select(
      db().ref('username').withSchema(TABLES.USER),
      db().ref('email').withSchema(TABLES.USER),
      db().ref('id').withSchema(TABLES.PASSWORD_RESET),
      db().ref('userId').withSchema(TABLES.PASSWORD_RESET),
      db().ref('challenge').withSchema(TABLES.PASSWORD_RESET),
      db().ref('expiresAt').withSchema(TABLES.PASSWORD_RESET),
      db().ref('createdAt').withSchema(TABLES.PASSWORD_RESET),
    ).table<PasswordReset>(TABLES.PASSWORD_RESET)
      .innerJoin<User>(TABLES.USER, 'user.id', 'password_reset.userId')
      .where(db().ref('expiresAt').withSchema(TABLES.PASSWORD_RESET), '>=', new Date())

    const count = +((await passwordResetsModel.clone().clearSelect().count({ count: '*' }).first())?.count ?? 0)

    switch (sortActive) {
      case 'username':
        passwordResetsModel.orderBy(db().ref('username').withSchema(TABLES.USER), sortDirection || 'asc')
        break
      case 'expiresAt':
      default:
        passwordResetsModel.orderBy(db().ref('expiresAt').withSchema(TABLES.PASSWORD_RESET), sortDirection || 'desc')
    }

    const passwordResets = await passwordResetsModel.clone().offset(page * pageSize).limit(pageSize)
    const result = { count, passwordResets }

    res.send(result satisfies PasswordResetsResponse)
  })

adminRouter.post('/passwordreset',
  zodValidate({ body: passwordResetCreateValidator }), async (req, res) => {
    const { userId } = req.body
    const user = await getUserById(userId)

    if (!user) {
      res.sendStatus(404)
      return
    }

    const passwordReset = await createPasswordReset(user.id)

    const result: PasswordResetUser = { ...passwordReset, username: user.username, email: user.email }
    res.send(result)
  })

adminRouter.delete('/passwordreset/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params

    const count = await db().table<PasswordReset>(TABLES.PASSWORD_RESET).delete().where({ id })

    if (!count) {
      res.sendStatus(404)
      return
    }

    res.send()
  })

adminRouter.post('/send_passwordreset/:id',
  zodValidate({
    params: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    const { id } = req.params
    const reset = await db().select().table<PasswordReset>(TABLES.PASSWORD_RESET).where({ id })
      .andWhere('expiresAt', '>=', new Date()).first()

    if (!reset) {
      res.sendStatus(404)
      return
    }

    const user = await getUserById(reset.userId)

    if (!user?.email) {
      res.sendStatus(400)
      return
    }

    await sendPasswordReset(reset, user, user.email)
    res.send()
  })

adminRouter.get('/emails',
  zodValidate({
    query: {
      page: zod.coerce.number<string>().int().min(0),
      pageSize: zod.coerce.number<string>().int().min(1),
      sortActive: zod.enum(['createdAt', 'to', 'type']).optional(),
      sortDirection: zod.enum(['asc', 'desc', '']).optional(),
    },
  }), async (req, res) => {
    const { page, pageSize, sortActive, sortDirection } = req.query

    const emailsModel = db().table<EmailLog>(TABLES.EMAIL_LOG)

    const count = +((await emailsModel.clone().clearSelect().count({ count: '*' }).first())?.count ?? 0)

    switch (sortActive) {
      case 'to':
        emailsModel.orderBy(sortActive, sortDirection || 'desc')
        break
      case 'type':
        emailsModel.orderBy(sortActive, sortDirection || 'desc')
        break
      case 'createdAt':
      default:
        emailsModel.orderBy('createdAt', sortDirection || 'desc')
    }

    const emails = (await emailsModel.clone().select().offset(page * pageSize).limit(pageSize)).map((e) => {
      return {
        ...e,
        body: e.body,
        subject: e.subject,
      }
    })

    const result = { count, emails }

    res.send(result satisfies EmailsResponse)
  })

adminRouter.post('/send_test_email',
  zodValidate({
    body: {
      email: zod.email({ pattern: zod.regexes.rfc5322Email }),
    },
  }), async (req, res) => {
    const { email } = req.body

    await sendTestNotification(email)

    res.send()
  })
