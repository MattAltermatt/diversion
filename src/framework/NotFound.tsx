import { useEffect, useState } from 'react'
import { isRouteErrorResponse, Link, useRouteError } from 'react-router-dom'
import { reloadForFreshChunks } from './RouteLoadError'
import { staleShell } from './staleShell'
import { NOT_FOUND_TITLE, useDocumentTitle } from './useDocumentTitle'

const healStaleShell = () => staleShell().onChunkLoadFailure()

/** The app's own "nothing here" screen (#427), in `RouteLoadError`'s layout.
 *
 *  Two callers: the catch-all `*` route (a path that matches no route — a truncated
 *  share link, an old link shape, an extra segment) and the /d/:slug screens when the
 *  slug names no diversion. Before it, the first fell through to React Router's
 *  developer page ("Hey developer 👋") and the second was a bare line of text; neither
 *  offered a way back to the gallery.
 *
 *  **It also arms the stale-shell heal (#426), because "not found" is often a lie.**
 *  The set of known slugs and routes is baked into the entry chunk, and the first visit
 *  after every deploy runs the PREVIOUS precached shell. So the visitor most likely to
 *  land here is a returning one opening the link to a piece that just shipped — no
 *  chunk ever fails, so nothing else would arm the heal. It reloads only with proof
 *  that a newer worker took the page (and once per entry script), so a genuinely bad
 *  link costs one background update check and nothing more.
 *
 *  A heading, not `role="alert"`: this is the whole page, present at load, not an
 *  urgent change to one — and an alert that is already in the DOM is announced
 *  inconsistently. The heading gives a screen reader something to land on. */
export function NotFound({
  title = 'This page doesn’t exist.',
  hint = 'The link may be mistyped or out of date.',
  onReload,
  autoHeal = healStaleShell,
}: {
  title?: string
  hint?: string
  /** Shows a Reload button when given. */
  onReload?: () => void
  autoHeal?: () => Promise<boolean>
}) {
  useDocumentTitle(NOT_FOUND_TITLE)
  const [reloading, setReloading] = useState(false)
  useEffect(() => {
    void autoHeal()
    // Once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="route-error">
      <div className="route-error-body">
        <h1 className="route-error-title">{title}</h1>
        <p className="route-error-hint">{hint}</p>
        <div className="route-error-actions">
          {onReload && (
            <button
              type="button"
              disabled={reloading}
              onClick={() => {
                setReloading(true)
                onReload()
              }}
            >
              {reloading ? 'Reloading…' : 'Reload'}
            </button>
          )}
          <Link to="/">← All diversions</Link>
        </div>
      </div>
    </div>
  )
}

/** /d/:slug where the slug names no diversion — the route matched, so the `*` route
 *  never sees it. The copy names the stale-page cause too, and offers the reload that
 *  fixes it, for the case the heal cannot prove (no service worker, an HTTP-cached
 *  `index.html`). */
export function UnknownDiversion({
  onReload = () => void reloadForFreshChunks(),
  autoHeal,
}: {
  onReload?: () => void
  autoHeal?: () => Promise<boolean>
}) {
  return (
    <NotFound
      title="There’s no diversion here."
      hint="The link may be mistyped, or this page may be older than the piece. Reloading checks for a newer version."
      onReload={onReload}
      autoHeal={autoHeal}
    />
  )
}

/** `errorElement` for the root route (#427): any error the router itself catches —
 *  a render throw outside the /d/:slug boundaries, a 404 the `*` route somehow
 *  missed — gets app chrome instead of React Router's developer page. A reload is the
 *  honest offer for a throw (this app's whole state is in the URL); a 404 is not
 *  something a reload fixes, so it gets the not-found screen.
 *
 *  No stale-shell heal on the throw path: nothing at root level loads a chunk today
 *  (chunk failures are caught lower, by `DiversionRoute`). A lazy route added outside
 *  that boundary would need `reloadForFreshChunks` here, as `RouteLoadError` has. */
export function RootError({ onReload = () => location.reload() }: { onReload?: () => void }) {
  const error = useRouteError()
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFound />
  return (
    <div className="route-error" role="alert">
      <div className="route-error-body">
        <h1 className="route-error-title">Something went wrong.</h1>
        <p className="route-error-hint">Reloading usually fixes it.</p>
        <div className="route-error-actions">
          <button type="button" onClick={onReload}>
            Reload
          </button>
          {/* A plain anchor, not <Link>: the router is what just failed, and a
              full navigation gets a fresh one. BASE_URL, not '/', or the deployed
              link leaves the app for the account's root page. */}
          <a href={import.meta.env.BASE_URL}>← All diversions</a>
        </div>
      </div>
    </div>
  )
}
