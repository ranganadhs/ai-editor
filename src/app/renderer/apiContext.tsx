import { createContext, useContext, type ReactNode } from 'react';
import type { Api } from '../api';

declare global {
  interface Window {
    api: Api;
  }
}

const ApiContext = createContext<Api | null>(null);

export function ApiProvider({ api, children }: { api: Api; children: ReactNode }) {
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;
}

export function useApi(): Api {
  const api = useContext(ApiContext);
  if (!api) throw new Error('useApi was called outside an ApiProvider');
  return api;
}
