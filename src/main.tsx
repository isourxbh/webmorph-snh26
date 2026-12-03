import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
// Inter is bundled (variable weight, latin + latin-ext incl. ₹, fetched by unicode-range), so type is identical on every OS.
import '@fontsource-variable/inter/wght.css';
import './styles/global.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
