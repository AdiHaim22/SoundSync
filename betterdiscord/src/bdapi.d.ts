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
  UI: {
    showToast(message: string, options?: { type?: 'info' | 'success' | 'warning' | 'error' }): void;
  };
  Logger: {
    info(pluginName: string, ...args: unknown[]): void;
    warn(pluginName: string, ...args: unknown[]): void;
    error(pluginName: string, ...args: unknown[]): void;
  };
};
