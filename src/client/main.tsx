import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/noor.css';
import './styles/fonts.css';
import './styles/app.css';
import './styles/app-extra.css';
import './lib/noor-ds.js';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
