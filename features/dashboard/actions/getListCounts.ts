/**
 * Get List Counts - dashboard server action to fetch item counts for all lists
 * Matches Dashboard1 implementation but uses dashboard's keystoneClient
 */

'use server'

import { PUBLIC_REQUEST_ERROR, safeErrorSummary } from '@/features/dashboard/lib/security';
import { keystoneClient } from '../lib/keystoneClient'

import { getAdminMetaAction } from './getAdminMetaAction'

type CountList = {
  key: string
  isSingleton: boolean
  graphql: { names: { listQueryName: string; listQueryCountName: string } }
}

export async function getListCounts() {
  try {
    // Derive selections only from this request's visible metadata, never client input.
    const meta = await getAdminMetaAction()
    if (!meta.success) return { success: false, error: PUBLIC_REQUEST_ERROR } as const
    const lists: CountList[] = meta.data.lists
    const listsToCount = lists.filter((list) => !list.isSingleton)
    const singletonLists = lists.filter((list) => list.isSingleton)

    const countQueries = listsToCount.flatMap((list) => {
      const countName = list.graphql?.names?.listQueryCountName
      return countName ? [`${list.key}: ${countName}`] : []
    })

    const singletonQueries = singletonLists.flatMap((list) => {
      const listQueryName = list.graphql?.names?.listQueryName
      return listQueryName ? [`singleton_${list.key}: ${listQueryName}(take: 1) { id }`] : []
    })

    const selections = [...countQueries, ...singletonQueries]
    if (selections.length === 0) return { success: true, data: {} }

    const query = `query GetListCounts { ${selections.join('\n')} }`
    
    return await keystoneClient(query)
  } catch (error: unknown) {
    console.error('Error fetching list counts:', safeErrorSummary(error))
    const errorMessage =
      PUBLIC_REQUEST_ERROR
    return { success: false, error: errorMessage }
  }
}