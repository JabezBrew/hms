import { Helmet, HelmetProvider } from 'react-helmet-async'
import { BreadcrumbProvider, BreadcrumbSetter } from '@/components/layout/PageBreadcrumb'

// Only workspace routes publish document titles and breadcrumbs.
export function PageMetaProvider({ children }) {
  return (
    <HelmetProvider>
      <BreadcrumbProvider>{children}</BreadcrumbProvider>
    </HelmetProvider>
  )
}

export function PageMeta({ title, breadcrumbs }) {
  return (
    <>
      {title ? (
        <Helmet>
          <title>{title}</title>
        </Helmet>
      ) : null}
      <BreadcrumbSetter breadcrumbs={breadcrumbs} />
    </>
  )
}

export function usePageMeta({ title, breadcrumbs }) {
  return <PageMeta title={title} breadcrumbs={breadcrumbs} />
}
