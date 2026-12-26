import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ApiProvider } from './apiContext';

createRoot(document.getElementById('root')!).render(
  <ApiProvider api={window.api}>
    <App />
  </ApiProvider>,
);
