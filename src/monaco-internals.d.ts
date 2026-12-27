declare module 'monaco-editor/base/browser/ui/hover/hoverDelegateFactory.js' {
  export interface IInstantHoverDelegate {
    readonly delay: number;
    dispose(): void;
    showHover(...args: unknown[]): unknown;
  }
  export function setHoverDelegateFactory(
    provider: (placement: 'mouse' | 'element', enableInstantHover: boolean) => IInstantHoverDelegate,
  ): void;
}

declare module 'monaco-editor/platform/hover/browser/hover.js' {
  export class WorkbenchHoverDelegate {
    constructor(placement: unknown, options: unknown, overrides: unknown);
  }
}

declare module 'monaco-editor/editor/standalone/browser/standaloneServices.js' {
  export const StandaloneServices: {
    initialize(overrides?: Record<string, unknown>): {
      createInstance(ctor: unknown, ...args: unknown[]): unknown;
    };
  };
}
