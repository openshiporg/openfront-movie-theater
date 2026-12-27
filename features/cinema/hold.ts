import type { PartyMode, Show } from './seating'

export type MyHold = {
  id: string; version: number; reviewId: string; ids: string[]; mode: PartyMode; expires: number; canRefresh: boolean
}
export type CheckoutReview = {
  reviewId:string; screeningId:string; expires:number; now:number; currency:string; totalMinor:number
  mode:PartyMode; together:boolean
  lines:{id:string; label:string; section:string; row:string; kind:string; companionFor:string|null;
    obstruction:string; amountMinor:number}[]
}
export type HoldRequest = {
  action: 'hold' | 'replace' | 'release' | 'refresh'; key: string
  revision: number; hash: string; layoutVersion: number; currency: string
  prior: { id: string; version: number } | null
  mode: PartyMode; lines: { id: string; amount: number }[]
}
export type Settlement = { key:string; outcome:'committed'|'fenced' }
export type HoldView = {
  settlement?: Settlement
  show: Show; now: number; mine: MyHold | null; result: 'current' | 'changed' | 'replayed' | 'conflict' | 'limit' | 'restricted'
}
