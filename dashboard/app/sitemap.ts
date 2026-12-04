import type { MetadataRoute } from 'next'
import { site } from '@/lib/marketing'
import { HELP_GUIDES } from '@/lib/help-guides'

export default function sitemap(): MetadataRoute.Sitemap {
  const pages = ['/', '/legal', '/help']
  const guides = HELP_GUIDES.map((guide) => `/help/${guide.slug}`)

  return [...pages, ...guides].map((path) => ({
    url: `${site.url}${path}`,
    lastModified: new Date('2026-12-04'),
  }))
}
