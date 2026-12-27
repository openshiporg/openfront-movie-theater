import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = { title: 'Movie Theater', description: 'Films, showtimes and seats' }
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en" suppressHydrationWarning><body>{children}</body></html>
}
