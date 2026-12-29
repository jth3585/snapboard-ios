import { useCallback, useEffect, useRef, useState } from 'react'

// Restart the entire interval even when the same photo is copied twice.
export function useTransient<T>(ms: number) {
  const [value, setValue] = useState<T>()
  const timer = useRef<number | undefined>(undefined)
  const show = useCallback(
    (next: T) => {
      window.clearTimeout(timer.current)
      setValue(next)
      timer.current = window.setTimeout(() => setValue(undefined), ms)
    },
    [ms],
  )
  useEffect(() => () => window.clearTimeout(timer.current), [])
  return [value, show] as const
}
