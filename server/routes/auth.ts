import { Router } from 'express'
import { getUserById } from '../db/user'
import appConfig from '../util/config'
import { createEmailVerification } from './interaction'
import { getInvitation } from '../db/invitations'
import { zodValidate } from '../util/zodValidate'
import zod from 'zod'
import type { InvitationBasic } from '@shared/api-response/InvitationBasic'

export const authRouter = Router()

authRouter.post('/send_verify_email',
  zodValidate({
    body: {
      id: zod.uuidv4(),
    },
  }), async (req, res) => {
    if (!appConfig.EMAIL_VERIFICATION) {
      res.sendStatus(400)
      return
    }
    const { id } = req.body

    const user = await getUserById(id)

    if (!user) {
      res.sendStatus(404)
      return
    }

    if (user.emailVerified) {
      res.status(400).send({ message: 'Email is already verified.' })
      return
    }

    const sent = await createEmailVerification(user)
    if (!sent) {
      res.status(400).send({ message: 'Verification Email could not be sent.' })
      return
    }

    res.send()
    return
  })

authRouter.get('/invitation/:id/:challenge',
  zodValidate({
    params: {
      id: zod.string(),
      challenge: zod.string(),
    },
  }), async (req, res) => {
    const { id, challenge } = req.params
    const invite = await getInvitation(id, challenge)
    if (!invite) {
      res.sendStatus(404)
      return
    }

    const inviteBasic: InvitationBasic = {
      id: invite.id,
      challenge: invite.challenge,
      username: invite.username,
      email: invite.email,
      name: invite.name,
    }

    res.send(inviteBasic satisfies InvitationBasic)
  })
