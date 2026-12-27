import Cinema from '@/features/storefront/Cinema'
export const dynamic = 'force-dynamic'
export default async function Page({ searchParams }: { searchParams: Promise<{ film?: string; show?: string; access?: string }> }) {
  const { film, show, access } = await searchParams
  return <Cinema access={access} film={film} show={show} />
}
