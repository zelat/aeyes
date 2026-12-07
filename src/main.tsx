import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AssetsProvider } from './store/AssetsContext';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AssetsProvider>
      <App />
    </AssetsProvider>
  </StrictMode>,
);
