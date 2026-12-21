// All icons use the same 16-pixel grid.
const paths = {
  lift: 'M6 1h4v2h2v2h2v2H2V5h2V3h2zM2 9h12v2h-2v2h-2v2H6v-2H4v-2H2z',
  pause: 'M3 2h4v12H3zM10 2h4v12h-4z',
  play:'M3 1h2v1h2v2h2v1h2v2h2v2h-2v2H9v1H7v2H5v1H3z',
  speed:'M1 3h2v1h2v2h2v1h1v2H7v1H5v2H3v1H1zM8 3h2v1h2v2h2v1h1v2h-1v1h-2v2h-2v1H8z',
  reset:'M2 2h2v2h1V3h2V2h5v1h2v2h1v7h-1v2h-2v1H5v-1H3v-2H2v-2h2v2h2v1h5v-1h2V6h-1V5h-1V4H7v1H6v1h2v2H2z',
  mute:'M1 6h3V5h1V4h1V3h2v10H6v-1H5v-1H4v-1H1zM10 5h2v2h1V5h2v2h-1v2h1v2h-2V9h-1v2h-2V9h1V7h-1z',
  sound:'M1 6h3V5h1V4h1V3h2v10H6v-1H5v-1H4v-1H1zM10 6h1v1h1v2h-1v1h-1zM12 3h1v1h1v2h1v4h-1v2h-1v1h-1v-2h1V5h-1z',
  gamepad:'M3 3h10v1h1v2h1v3h1v4h-1v1h-3v-1h-1v-1h-1v-1H6v1H5v1H4v1H1v-1H0V9h1V6h1V4h1z M4 5v2H2v1h2v2h1V8h2V7H5V5z M11 5v2h2V5z M9 8v2h2V8z',
  stats:'M1 9h3v6H1zM6 5h3v10H6zM11 1h3v14h-3z',
  people:'M4 2h4v1h1v4H8v1H4V7H3V3h1zM3 9h6v1h2v2h1v2H0v-2h1v-2h2zM10 3h3v1h1v3h-1v1h-3zM11 9h3v1h1v1h1v3h-3v-3h-1v-1h-1z',
  open:'M7 1h2v14H7zM6 3v10H5v-1H4v-1H3v-1H2V9H1V7h1V6h1V5h1V4h1V3zM10 3h1v1h1v1h1v1h1v1h1v2h-1v1h-1v1h-1v1h-1v1h-1z',
  close:'M7 1h2v14H7zM1 3h1v1h1v1h1v1h1v1h1v2H5v1H4v1H3v1H2v1H1zM15 3v10h-1v-1h-1v-1h-1v-1h-1V9h-1V7h1V6h1V5h1V4h1V3z',
  up:'M7 4h2v2h2v2h2v2h2v2H1v-2h2V8h2V6h2z',
  down:'M7 12h2v-2h2V8h2V6h2V4H1v2h2v2h2v2h2z',
  car:'M2 2h12v1h1v12H1V3h1zM3 5v8h4V5zM9 5v8h4V5z',
}

export type Icon = keyof typeof paths
export function icon(name:Icon) {
  return `<svg viewBox="0 0 16 16" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="${paths[name]}"/></svg>`
}
