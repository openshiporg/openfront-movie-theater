'use server'
import { checkSelection } from './programme'

// A read only quote, deliberately not a hold or a purchase.
export async function reviewSeats(id: string, revision: number, version: number, hash: string, seats: string[], mode: 'individual' | 'together') {
  if (typeof id !== 'string' || typeof hash !== 'string' || hash.length !== 64 || !Number.isSafeInteger(revision)) return null
  return checkSelection(id, revision, version, hash, seats, mode)
}
