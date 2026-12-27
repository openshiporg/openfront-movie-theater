'use server'
import { keystoneClient } from '@/features/dashboard/lib/keystoneClient'
import { fields, type Change, type Desk } from './contract'

export async function prepare(input:Change) {
  const response = await keystoneClient<{prepareSeatBlock:Desk}>(
    'mutation PrepareSeatBlock($input:SeatBlockChange!){prepareSeatBlock(input:$input){'+fields+'}}',{input})
  return response.success ? response.data.prepareSeatBlock : null
}

export async function settle(screeningId:string,key:string) {
  const response = await keystoneClient<{settleSeatBlock:Desk}>(
    'mutation SettleSeatBlock($id:ID!,$key:String!){settleSeatBlock(screeningId:$id,key:$key){'+fields+'}}',{id:screeningId,key})
  return response.success ? response.data.settleSeatBlock : null
}

export async function change(input:Change) {
  const response = await keystoneClient<{changeSeatBlock:Desk}>(
    'mutation SeatChange($input:SeatBlockChange!){changeSeatBlock(input:$input){'+fields+'}}',{input})
  return response.success ? response.data.changeSeatBlock : null
}
