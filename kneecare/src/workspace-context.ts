import { createContext, useContext } from 'react'
import type { WorkspaceState } from './workspace'

export const Workspace = createContext<WorkspaceState | null>(null)

export function useWorkspace() {
  const value = useContext(Workspace)
  if (!value) throw new Error('Workspace provider missing')
  return value
}
