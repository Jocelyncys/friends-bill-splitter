/** The invite token kept on the device that created the event (null elsewhere, or without storage). */
export function readInviteToken(eventId: string): string | null {
  try {
    return localStorage.getItem(`inviteToken:${eventId}`)
  } catch {
    return null
  }
}
