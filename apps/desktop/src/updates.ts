import { useCallback, useEffect, useRef, useState } from 'react'
import { checkUpdate, readUpdate, setAutoUpdate, type UpdateStatus } from './api'

const CHECK_MS = 6 * 60 * 60 * 1000

export type Updates = {
  status?: UpdateStatus
  checking: boolean
  /** Whether the last check has found nothing newer. */
  latest: boolean
  /** Why the check that the user asked for has failed. */
  error: unknown
  check: () => void
}

/** Looks for updates at the start and regularly, if `auto` is on. */
export function useUpdates(auto: boolean): Updates {
  const [status, setStatus] = useState<UpdateStatus>()
  const [checking, setChecking] = useState(false)
  const [latest, setLatest] = useState(false)
  const [error, setError] = useState<unknown>()
  // An answer counts only if nothing newer has been asked since.
  const version = useRef(0)

  const look = useCallback(async (asked: boolean) => {
    const own = ++version.current
    const found = await checkUpdate(asked)
    if (own !== version.current) return
    setStatus(found)
    setLatest(found.ready === null)
    setError(undefined)
  }, [])

  useEffect(() => {
    readUpdate().then(setStatus, () => {})
  }, [])

  useEffect(() => {
    setAutoUpdate(auto).catch(() => {})
  }, [auto])

  const supported = status?.supported
  useEffect(() => {
    if (!auto || !supported) return
    // Without a network this fails, and the next one may not.
    const quietly = () => void look(false).catch(() => {})
    quietly()
    const timer = setInterval(quietly, CHECK_MS)
    return () => clearInterval(timer)
  }, [auto, supported, look])

  const check = async () => {
    setChecking(true)
    setLatest(false)
    setError(undefined)
    try {
      await look(true)
    } catch (e) {
      setError(e)
    } finally {
      setChecking(false)
    }
  }
  return { status, checking, latest, error, check }
}
