import {Component, StrictMode, type ErrorInfo, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Samdania app failed to render.', error, info);
    try {
      sessionStorage.setItem('samdania-render-error', JSON.stringify({
        message: error.message,
        stack: error.stack,
        componentStack: info.componentStack,
        at: new Date().toISOString(),
      }));
      const reloadKey = 'samdania-render-reload-at';
      const lastReload = sessionStorage.getItem(reloadKey);
      if (!lastReload) {
        sessionStorage.setItem(reloadKey, Date.now().toString());
        void (async () => {
          if ('caches' in window) {
            const names = await caches.keys();
            await Promise.all(names.map((name) => caches.delete(name)));
          }
          window.location.reload();
        })();
      }
    } catch {
      // Diagnostic storage is optional.
    }
  }

  render() {
    if (this.state.failed) {
      return (
        <main className="min-h-screen w-full flex items-center justify-center bg-[#f8f7f4] p-6">
          <div className="w-full max-w-sm rounded-2xl border border-red-200 bg-white p-6 text-center shadow-sm">
            <h1 className="text-base font-bold text-red-700">পেজটি খুলতে সমস্যা হয়েছে</h1>
            <p className="mt-2 text-sm text-stone-600">পেজটি Reload করুন। সমস্যাটি থাকে তাহলে ব্রাউজার cache clear করুন।</p>
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  try {
                    if ('caches' in window) {
                      const names = await caches.keys();
                      await Promise.all(names.map((name) => caches.delete(name)));
                    }
                  } finally {
                    window.location.reload();
                  }
                })();
              }}
              className="mt-4 w-full rounded-lg bg-[#4a5d4e] px-4 py-2.5 text-sm font-bold text-white"
            >
              Reload
            </button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
