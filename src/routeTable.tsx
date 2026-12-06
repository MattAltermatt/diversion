import type { RouteObject } from 'react-router-dom'
import { Gallery } from './routes/Gallery'
import { PlayScreen } from './routes/PlayScreen'
import { DIVERSION_SEGMENT } from './framework/routes'
import { NotFound, RootError } from './framework/NotFound'
import { ConfigRoute, DiversionRoute, Root } from './RouteShell'

// The app's route table, in its own module so NotFound.test.tsx can mount these exact
// routes in a memory router — a test against a hand-built copy would pass with the
// real `*` route deleted. (Exporting it from App.tsx trips react/only-export-components.)
export const routes = [
  {
    element: <Root />,
    // Without it, any error the router catches renders React Router's developer
    // page ("Hey developer 👋") to visitors (#427).
    errorElement: <RootError />,
    children: [
      { path: '/', element: <Gallery /> },
      {
        path: `/${DIVERSION_SEGMENT}/:slug`,
        element: (
          <DiversionRoute>
            <ConfigRoute />
          </DiversionRoute>
        ),
      },
      {
        path: `/${DIVERSION_SEGMENT}/:slug/play`,
        element: (
          <DiversionRoute>
            <PlayScreen />
          </DiversionRoute>
        ),
      },
      // A path that matches nothing above (#427). Inside Root, so it keeps
      // ScrollRestoration like every other screen.
      { path: '*', element: <NotFound /> },
    ],
  },
] satisfies RouteObject[]
