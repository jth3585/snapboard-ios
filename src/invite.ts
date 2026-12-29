import { native, relay } from './platform'
const base = (relay || location.origin) + '/#pair='
const valid = /^[a-zA-Z0-9_-]{43}$/
export type RelayInvite = { origin: string; qr: string }

// Only the exact HTTPS links produced by ReceiveCode may suggest a new server.
// Never navigate to a scanned URL or store the one-time pairing secret.
export function readRelayInvite(data: string): RelayInvite | undefined {
  if (data.length > 400 || !data.startsWith('https://')) return
  try {
    const { origin, hash } = new URL(data)
    const qr = hash.slice('#pair='.length)
    if (valid.test(qr) && data === origin + '/#pair=' + qr) return { origin, qr }
  } catch {
    return
  }
}
export function invitationURL(qr: string) {
  return base + qr
}
export function scanInvitation(data: string) {
  for (const prefix of [base, 'snapboard:pair:']) {
    if (data.startsWith(prefix)) {
      const key = data.slice(prefix.length)
      if (valid.test(key)) return key
    }
  }
}
// A fragment does not travel to the server. Remove it before the user can copy the page address.
export function takeInvitation() {
  if (native || !location.hash.startsWith('#pair=')) return
  const key = scanInvitation(location.href)
  history.replaceState(null, '', location.pathname + location.search)
  return key
}
