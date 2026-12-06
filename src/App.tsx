import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import { routes } from './routeTable'

// import.meta.env.BASE_URL is '/diversion/' in the Pages build, '/' in dev.
const baseUrl = import.meta.env.BASE_URL
const basename = baseUrl === '/' ? undefined : baseUrl.replace(/\/$/, '')

const router = createBrowserRouter(routes, { basename })

export default function App() {
  return <RouterProvider router={router} />
}
