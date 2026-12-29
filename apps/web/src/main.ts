/** Starts the company's page. */
import './app.css';

import { createElement } from 'react';
import { createRoot } from 'react-dom/client';

import { browserStorage, computerIsDark, readPreferences, showAppearance, themeFor } from './preferences.js';
import { Root } from './root.js';

/* In development alone, errors are posted to the service; awaited, so that it watches before the page is drawn. */
if (import.meta.env.DEV) await import('./adapters/error-report.js');
/* Shown before anything is drawn, so the first frame is already in the person's own light or dark and colour. */
const kept = readPreferences(browserStorage());
showAppearance(document.documentElement, themeFor(kept.mode, computerIsDark()), kept.base);
const root = document.getElementById('root');
if (root !== null) createRoot(root).render(createElement(Root));
