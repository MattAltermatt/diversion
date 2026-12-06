/** Test-only: an argument-recording proxy over a 2D mock context. Every method call is logged as
 *  `[name, ...args]` and every property set as `['=prop', value]`; gradients are logged by id with
 *  their `addColorStop` calls, so the log pins exactly what is painted. Numbers are rounded to 1e-9
 *  so float noise below a device pixel cannot fail a parity comparison. */
export type Entry = (string | number | boolean | null)[]

const norm = (v: unknown): string | number | boolean | null => {
  if (typeof v === 'number') return Math.round(v * 1e9) / 1e9
  if (typeof v === 'string' || typeof v === 'boolean') return v
  if (v && typeof v === 'object' && '__gid' in v) return `grad#${(v as { __gid: number }).__gid}`
  return v == null ? null : typeof v
}

export function recording<T extends object>(target: T, log: Entry[], overrides: Record<string, unknown> = {}): T {
  let gid = 0
  return new Proxy(target as unknown as Record<string, unknown>, {
    get(t, prop) {
      if (typeof prop === 'string' && prop in overrides) return overrides[prop]
      const v = t[prop as string]
      if (typeof v !== 'function') return v
      return (...args: unknown[]) => {
        log.push([prop as string, ...args.map(norm)])
        const out = (v as (...a: unknown[]) => unknown).apply(t, args)
        if (prop === 'createRadialGradient' || prop === 'createLinearGradient') {
          const id = gid++
          return {
            __gid: id,
            addColorStop: (o: number, c: string) => { log.push([`grad#${id}.addColorStop`, norm(o), c]) },
          }
        }
        return out
      }
    },
    set(t, prop, value) {
      log.push([`=${String(prop)}`, norm(value)])
      t[prop as string] = value
      return true
    },
  }) as unknown as T
}
