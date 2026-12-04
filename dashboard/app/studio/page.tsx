import type { Metadata } from 'next'
import { StudioDemo } from '@/components/studio/studio-demo'

export const metadata: Metadata = {
  title: 'Studio preview',
  description: 'A preview of the Legends Assistant war room console, built on sample data.',
  robots: { index: false, follow: false },
}

export default function StudioPreviewPage() {
  return <StudioDemo />
}
