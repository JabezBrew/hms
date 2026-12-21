import { Route } from 'react-router-dom'
import { FeatureBasedRoute } from '@/components/auth/FeatureBasedRoute'
import { RoleBasedRoute } from '@/components/auth/RoleBasedRoute'
import { Layout } from '@/components/layout/layout'
import { PageMeta } from '@/shared/hooks/usePageMeta'
import { ROUTE_LAYOUTS } from './routeTypes'

function wrapWithLayout(route, content) {
  const { layout } = route

  if (layout === ROUTE_LAYOUTS.APP) {
    return <Layout>{content}</Layout>
  }
  return content
}

export function renderRoutes(routes) {
  return routes.map((route) => {
    const Component = route.component
    const withMeta = (
      <>
        {(route.title || route.breadcrumbs) && (
          <PageMeta title={route.title} breadcrumbs={route.breadcrumbs} />
        )}
        <Component {...(route.props || {})} />
      </>
    )

    const withLayout = wrapWithLayout(route, withMeta)

    return (
      <Route
        key={route.path}
        path={route.path}
        element={
          <FeatureBasedRoute features={route.features}>
            <RoleBasedRoute routePath={route.path} allowedRoles={route.roles} allowedCapabilities={route.capabilities}>
              {withLayout}
            </RoleBasedRoute>
          </FeatureBasedRoute>
        }
      />
    )
  })
}
