import * as React from "react"

const MOBILE_BREAKPOINT = 768

// austere-axi: `breakpoint` (the review page's sidebar needs more room than the hub's), read during render: the first
// render already knows the width, and in the owner's app a move between the hub and a page (each its own breakpoint)
// draws the sidebar as a column or a sheet in that same render, never the other one first.
export function useIsMobile(breakpoint = MOBILE_BREAKPOINT) {
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      const mql = window.matchMedia(`(max-width: ${breakpoint - 1}px)`)
      mql.addEventListener("change", onChange)
      return () => mql.removeEventListener("change", onChange)
    },
    [breakpoint],
  )
  return React.useSyncExternalStore(subscribe, () => window.innerWidth < breakpoint)
}
