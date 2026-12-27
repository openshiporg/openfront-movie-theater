'use server'
import { cookies } from 'next/headers'
import { keystoneContext } from '@/features/keystone/context'
import { randomToken, digestToken } from '@/features/keystone/mcp-oauth/core'
import { seatSession, prepareAttempt, resolveAttempt, discoverAttempt, checkoutReview } from '@/features/keystone/lib/seatHolds'
import { readShow, reviewLines } from './programme'
import type { HoldRequest } from '../cinema/hold'

const cookie = '__Host-cinema-guest'
// Establish proof in a separate response. No inventory writes until the browser
// proves it received this exact credential, including across competing tabs.
export async function prepareGuest() {
  const jar = await cookies()
  let token = jar.get(cookie)?.value
  if (!token || !/^seat_[A-Za-z0-9_-]{43}$/.test(token)) {
    token = randomToken('seat_')
  }
  // Renew the same credential on page entry, not on polling. Its lifetime must
  // outlast any newly created twelve-minute hold window.
  jar.set(cookie,token,{httpOnly:true,secure:true,sameSite:'lax',path:'/',maxAge:86400})
  return digestToken(token,'cinema-browser-binding')
}

async function guest(binding:string) {
  const token = (await cookies()).get(cookie)?.value
  if (!token || !/^seat_[A-Za-z0-9_-]{43}$/.test(token) || digestToken(token,'cinema-browser-binding') !== binding) {
    throw Error('Seat session changed')
  }
  return digestToken(token,'cinema-guest')
}

export async function prepareHold(screeningId:string, binding:string, command:HoldRequest) {
  return prepareAttempt(keystoneContext.prisma,screeningId,await guest(binding),command)
}

export async function pendingHold(screeningId:string, binding:string) {
  return discoverAttempt(keystoneContext.prisma,screeningId,await guest(binding))
}

export async function recoverHold(screeningId:string, binding:string, key:string) {
  return resolveAttempt(keystoneContext.prisma,readShow,screeningId,await guest(binding),key)
}

export async function holdAction(screeningId:string, binding:string, command?:HoldRequest, requireSettled = false) {
  return seatSession(keystoneContext.prisma,readShow,screeningId,await guest(binding),command,requireSettled)
}

export async function reviewCheckout(screeningId:string, binding:string, reviewId:string) {
  return checkoutReview(keystoneContext.prisma,readShow,screeningId,await guest(binding),reviewId)
}

export async function reviewOwned(binding:string, screeningId:string, revision:number, layoutVersion:number, hash:string,
  ids:string[], mode:HoldRequest['mode']) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 8 || ids.some(id=>typeof id !== 'string' || id.length > 80) ||
      (mode !== 'individual' && mode !== 'together')) return null
  const current = await holdAction(screeningId,binding)
  if (!current || current.result !== 'current' || current.show.revision !== revision || current.show.layoutVersion !== layoutVersion || current.show.geometryHash !== hash) return null
  return reviewLines(current.show,ids,mode)
}
