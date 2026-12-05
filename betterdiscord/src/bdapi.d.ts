// Minimal typings for the parts of BetterDiscord's BdApi that SoundSync uses.

declare const BdApi: {
  Webpack: {
    getStore(name: string): any;
    getByKeys(...keys: string[]): any;
  };
  Data: {
    load(pluginName: string, key: string): unknown;
    save(pluginName: string, key: string, data: unknown): void;
  };
  DOM: {
    addStyle(id: string, css: string): void;
    removeStyle(id: string): void;
  };
  ContextMenu: {
    /** Calls `callback(returnValue, props)` whenever the menu with this navId renders. Returns an unpatch function. */
    patch(navId: string, callback: (tree: any, props: any) => void): () => void;
    buildItem(item: Record<string, unknown>): any;
  };
  UI: {
    showToast(message: string, options?: { type?: 'info' | 'success' | 'warning' | 'error' }): void;
  };
  Logger: {
    info(pluginName: string, ...args: unknown[]): void;
    warn(pluginName: string, ...args: unknown[]): void;
    error(pluginName: string, ...args: unknown[]): void;
  };
};
