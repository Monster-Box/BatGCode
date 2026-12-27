import type { BatApi, WorkspaceInfo } from '../shared/types';

export interface BatgCodeDebug {
  getWorkspace(): WorkspaceInfo | null;
  getOpenTabs(): { path: string; name: string; dirty: boolean; active: boolean }[];
  getActivePath(): string | null;
  getActiveContent(): string | null;
  openFile(path: string): Promise<void>;
  saveActive(): Promise<boolean>;
  closeActive(): Promise<void>;
}

declare global {
  interface Window {
    api: BatApi;
    __batgcode: BatgCodeDebug;
  }
}
