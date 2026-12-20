import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@fontsource-variable/plus-jakarta-sans';
import './styles/app.css';
import App from './App';
import { AuthProvider } from './state/auth';
import { CartProvider } from './state/cart';
import { ToastProvider } from './state/toast';
import { ApiError, setToken } from './lib/api';
import { applyTheme, injectedToken } from './integration/host';
import { HostBridge } from './integration/HostBridge';
import { ErrorBoundary } from './components/system';

// Host setup runs before the first render: theme (no flash of the wrong colours) and a
// session a native host injected into the WebView.
applyTheme();
if (injectedToken) { try { localStorage.removeItem('bell.roles'); } catch { /* ignore */ } setToken(injectedToken); }

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      refetchOnWindowFocus: true,
      // Don't retry what will fail again (bad input, no access, not found).
      retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 2,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <AuthProvider>
            <CartProvider>
              <ErrorBoundary>
                <HostBridge />
                <App />
              </ErrorBoundary>
            </CartProvider>
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
