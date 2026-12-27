import Link from 'next/link'
import { PageContainer } from './PageContainer'

export function MetadataUnavailable() {
  return (
    <PageContainer breadcrumbs={[{ type: 'page', label: 'Dashboard' }]}>
      <div className="p-6">
        <p role="alert">Dashboard metadata is unavailable. Check your access and reload.</p>
        <Link className="underline" href="/dashboard/seat-operations">Seat operations</Link>
      </div>
    </PageContainer>
  )
}
