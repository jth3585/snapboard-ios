import { useEffect } from 'react'
import { deviceLabel, needsHost, relay, type Pair } from './platform'
import type { RelayInvite } from './invite'

export type Item = { id: string; seq: number; ready: boolean; copy: boolean; grant: string; until: number }
export type State = {
  paired: boolean
  peer: string
  online: boolean
  standby?: boolean
  version: string
  items?: Item[]
  receipts?: { id: string; receipt: 'saved' | 'copied'; relayMs?: number | null }[]
}
export class APIError extends Error {}
export function request<T = void>(
  path: string,
  token = '',
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
  grant?: Item,
): Promise<T> {
  return requestAt<T>(relay, path, token, method, body, signal, grant)
}

// Only an explicit first pairing may use a QR-supplied origin. No account
// token, stored photo or server credentials are attached to this request.
export async function joinNewRelay({ origin, qr }: RelayInvite, signal: AbortSignal): Promise<Pair> {
  if (!needsHost || localStorage.send || localStorage.receive || localStorage.relay)
    throw new APIError('ALREADY_CONFIGURED')
  const result = await requestAt<Pair>(origin, 'join', '', 'POST', { device: deviceLabel, qr }, signal)
  if (
    !result ||
    typeof result.token !== 'string' ||
    !/^[a-zA-Z0-9_-]{43}$/.test(result.token) ||
    typeof result.peer !== 'string' ||
    !result.peer.trim() ||
    result.peer.length > 64
  )
    throw new APIError('INVALID_REPLY')
  return { token: result.token, peer: result.peer }
}

async function requestAt<T>(
  origin: string,
  path: string,
  token = '',
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
  grant?: Item,
): Promise<T> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort)
  const timeout = setTimeout(abort, 25000)
  try {
    if (signal?.aborted) throw new Error('aborted')
    const headers = new Headers()
    if (token) headers.set('Authorization', 'Bearer ' + token)
    if (grant) {
      headers.set('X-Grant', grant.grant)
      headers.set('X-Until', String(grant.until))
    }
    const data = body instanceof Blob ? body : body ? JSON.stringify(body) : undefined
    if (typeof data === 'string') headers.set('Content-Type', 'application/json')
    if (data instanceof Blob && path.includes('?delayed')) headers.set('X-Delayed', '1')
    const res = await fetch(origin + '/api/' + path, {
      credentials: origin === relay ? 'same-origin' : 'omit',
      signal: controller.signal,
      headers,
      body: data,
      method,
      cache: 'no-store',
      redirect: 'error',
    })
    if (!res.ok) throw new APIError((await res.json()).error)
    if (res.status === 204) return undefined as T
    return await (grant ? res.blob() : res.json())
  } finally {
    signal?.removeEventListener('abort', abort)
    clearTimeout(timeout)
  }
}
export function download(token: string, item: Item, part: 'preview' | 'full', signal: AbortSignal) {
  return request<Blob>('photo/' + item.id + '/' + part, token, 'GET', undefined, signal, item)
}
// Watch the last revision and request a fresh snapshot on network or visibility changes.
export function useWatch(
  token: string,
  listen: boolean,
  receive: (s: State, signal: AbortSignal) => Promise<void>,
  error: (revoked: boolean) => void,
) {
  useEffect(() => {
    if (!token) return
    let running = true,
      controller: AbortController | undefined,
      wait: number | undefined,
      backoff = 600
    async function start() {
      controller?.abort()
      clearTimeout(wait)
      if (!running || document.hidden) return
      const { signal } = (controller = new AbortController())
      let version = ''
      while (!signal.aborted) {
        try {
          const s = await request<State>(
            'state?listen=' + Number(listen) + '&version=' + version,
            token,
            'GET',
            undefined,
            signal,
          )
          if (signal.aborted) return
          await receive(s, signal)
          version = s.version
          backoff = 600
        } catch (e) {
          if (signal.aborted) return
          const revoked = e instanceof APIError && e.message === 'REVOKED'
          error(revoked)
          if (!revoked && running) wait = window.setTimeout(start, backoff)
          backoff = Math.min(backoff * 2, 10000)
          break
        }
      }
    }
    start()
    window.addEventListener('online', start)
    document.addEventListener('visibilitychange', start)
    return () => {
      running = false
      clearTimeout(wait)
      controller?.abort()
      window.removeEventListener('online', start)
      document.removeEventListener('visibilitychange', start)
    }
  }, [token, listen, receive, error])
}
