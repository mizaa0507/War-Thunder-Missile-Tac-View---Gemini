/** HH:MM:SS.mmm */
export function formatSimTime(seconds: number): string {
  const totalMs = Math.floor(seconds * 1000)
  const ms = totalMs % 1000
  const s = Math.floor(totalMs / 1000) % 60
  const m = Math.floor(totalMs / 60_000) % 60
  const h = Math.floor(totalMs / 3_600_000)
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)}.${pad(ms, 3)}`
}

export function formatScale(scale: number): string {
  return `×${scale >= 1 ? scale.toFixed(scale % 1 === 0 ? 0 : 2) : scale.toFixed(2)}`
}

/** Metres → "850 m" / "12.4 km". */
export function formatDistance(m: number): string {
  const a = Math.abs(m)
  return a < 10_000 ? `${m.toFixed(0)} m` : `${(m / 1000).toFixed(1)} km`
}

export function formatSigned(n: number, digits = 0): string {
  return `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(digits)}`
}

function pad(n: number, w: number): string {
  return n.toString().padStart(w, '0')
}
