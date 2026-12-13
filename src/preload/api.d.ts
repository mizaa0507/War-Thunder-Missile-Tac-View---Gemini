export {}

declare global {
  interface Window {
    /** Exposed by the preload script. Undefined when the renderer runs in a plain browser. */
    tacview?: {
      readonly platform: string
      readonly versions: {
        readonly electron: string
        readonly chrome: string
        readonly node: string
      }
    }
  }
}
