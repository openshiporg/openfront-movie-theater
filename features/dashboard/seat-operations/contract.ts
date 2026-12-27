export const fields = 'screeningId cinemaId title revision eventId outcome commandKey pendingKey pendingAction pendingLabels admitBefore seats { id label section row kind status group blockId reason expiresAt }'
export type Desk = {
  commandKey:string|null; pendingKey:string|null; pendingAction:string|null; pendingLabels:string[]|null; admitBefore:string|null
  screeningId:string; cinemaId:string; title:string; revision:number; eventId:string|null; outcome:string
  seats:{id:string; label:string; section:string; row:string; kind:string; status:string; group:string[];
    blockId:string|null; reason:string|null; expiresAt:string|null}[]
}
export type Change = Pick<Desk,'screeningId'|'cinemaId'|'revision'> & {
  key:string; action:'block'|'unblock'; seats:string[]; blocks:string[]; reason:string; minutes:number|null
}
