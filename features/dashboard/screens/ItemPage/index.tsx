/**
 * ItemPage - Server Component
 * Based on Keystone's ItemPage but adapted for server-side rendering
 */

import { PUBLIC_REQUEST_ERROR } from '@/features/dashboard/lib/security';
import { getItemAction } from '../../actions/getItemAction'
import { MetadataUnavailable } from '../../components/MetadataUnavailable'
import { getListByPath } from '../../actions/getListByPath'
import { getItemValidationAction } from '../../actions'
import { notFound } from 'next/navigation'
import { ItemPageClient } from './ItemPageClient'

interface ItemPageParams {
  params: Promise<{
    listKey: string
    id: string
  }>
}

export async function ItemPage({ params }: ItemPageParams) {
  const resolvedParams = await params
  const listKey = resolvedParams.listKey
  const itemId = resolvedParams.id

  const list = await getListByPath(listKey)

  if (list === null) return <MetadataUnavailable />
  if (!list) {
    notFound()
  }

  // Fetch item data with cache options
  const cacheOptions = {
    next: {
      tags: [`item-${list.key}-${itemId}`],
      revalidate: 3600,
    },
  }

  // Use the working dashboard action for item data
  const response = await getItemAction(list, itemId, {}, cacheOptions)

  let fetchedItem: Record<string, unknown> = {}

  if (response.success) {
    fetchedItem = response.data.item as Record<string, unknown>
  } else {
    return <p role="alert">{PUBLIC_REQUEST_ERROR}</p>
  }

  // Never mutate request-cached metadata or infer edit access from a missing mode.
  const validation = await getItemValidationAction(list.key, itemId)
  if (!validation.success || !validation.data) return <MetadataUnavailable />
  const fields: Record<string, any> = {}
  for (const [path, field] of Object.entries<any>(list.fields)) {
    const itemView = validation.data[path]
    if (!itemView) return <MetadataUnavailable />
    // The hidden ID controller supplies update/delete identity, not an editable input.
    if (path === 'id' || itemView.fieldMode !== 'hidden') {
      fields[path] = { ...field, fieldMeta: itemView.fieldMeta, itemView }
    }
  }
  const enhancedList = { ...list, fields }

  return (
    <ItemPageClient
      list={enhancedList}
      item={fetchedItem}
      itemId={itemId}
    />
  )
}

export default ItemPage