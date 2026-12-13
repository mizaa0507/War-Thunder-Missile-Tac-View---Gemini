import { contextBridge } from 'electron'

/**
 * Minimal, explicit API surface exposed to the renderer.
 * Extend this (e.g. with IPC calls for file I/O / replay loading) as the app grows.
 */
const api = {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }
} as const

contextBridge.exposeInMainWorld('tacview', api)

export type TacviewApi = typeof api
