import { native, relay } from './platform'
const base = (relay || location.origin) + '/#pair='
const valid = /^[a-zA-Z0-9_-]{43}$/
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
