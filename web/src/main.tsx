import React, { useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './auth';
import { UiProvider } from './components/ui';
import { SchedulePage } from './pages/SchedulePage';
import { WorkersPage } from './pages/WorkersPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { ActivityPage, MyShiftsPage, ReportsPage, SettingsPage } from './pages/OtherPages';
import { AdminsPage } from './pages/AdminsPage';
import { TimePunchesPage } from './pages/TimePunchesPage';
import { TimeOffPage } from './pages/TimeOffPage';
import { ShiftRequestsPage } from './pages/ShiftRequestsPage';
import { AttentionPage } from './pages/AttentionPage';
import { AlertsPage } from './pages/AlertsPage';
import { SystemPage } from './pages/SystemPage';
import { resyncPush } from './push';
import {
  ForgotPasswordPage,
  LandingPage,
  OnboardingPage,
  SetPasswordPage,
  SignInPage,
  SignUpPage,
} from './pages/AccountPages';
import { AppHeader } from './components/AppHeader';
import { PrivacyPage, TermsPage } from './pages/LegalPages';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1 } } });

function Centered({ children }: { children: React.ReactNode }) {
  return <main id="main" className="centered">{children}</main>;
}

/** Admins with alerts already on: make sure the server still has this device (runs once per sign-in). */
function PushResync() {
  useEffect(() => {
    void resyncPush();
  }, []);
  return null;
}

function Shell() {
  const { loading, configError, session, user, needsOnboarding, recovery, signOut } = useAuth();
  const { pathname } = useLocation();

  // The legal pages are public: the same page signed in or out, without waiting for sign-in.
  if (pathname === '/terms') return <TermsPage />;
  if (pathname === '/privacy') return <PrivacyPage />;

  if (loading) return <p style={{ padding: 16 }} role="status">Loading…</p>;
  if (configError) {
    return (
      <Centered>
        <div className="login card">
          <h1>Sign-in isn’t available</h1>
          <p className="issue error">{configError}</p>
        </div>
      </Centered>
    );
  }

  // Signed out: public pages.
  if (!session) {
    return (
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/signin" element={<Centered><SignInPage /></Centered>} />
        <Route path="/signup" element={<Centered><SignUpPage /></Centered>} />
        <Route path="/forgot-password" element={<Centered><ForgotPasswordPage /></Centered>} />
        {/* Expired or already-used email links land here without a session. */}
        <Route path="/reset-password" element={<Navigate to="/forgot-password" replace />} />
        <Route path="/accept-invite" element={<Navigate to="/signin" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    );
  }

  // Arrived from a password-reset or invitation email: choose a password first.
  if (recovery) return <Centered><SetPasswordPage mode={recovery} /></Centered>;

  // Signed in, but not part of a business yet.
  if (!user) {
    if (needsOnboarding) return <Centered><OnboardingPage /></Centered>;
    return <p style={{ padding: 16 }} role="status">Loading…</p>;
  }

  const sup = user.role === 'SUPERVISOR';
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      {sup && <PushResync />}
      <AppHeader organizationName={user.organizationName} userName={user.name} isAdmin={sup} isSystemAdmin={!!user.isSystemAdmin} onSignOut={() => void signOut()} />
      <main id="main">
        <Routes>
          {sup ? (
            <>
              <Route path="/" element={<SchedulePage />} />
              <Route path="/workers" element={<WorkersPage />} />
              <Route path="/templates" element={<TemplatesPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/punches" element={<TimePunchesPage />} />
              <Route path="/attention" element={<AttentionPage />} />
              <Route path="/time-off" element={<TimeOffPage />} />
              <Route path="/shift-requests" element={<ShiftRequestsPage />} />
              <Route path="/activity" element={<ActivityPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/admins" element={<AdminsPage />} />
              <Route path="/account/alerts" element={<AlertsPage />} />
            </>
          ) : (
            <Route path="/" element={<MyShiftsPage />} />
          )}
          {user.isSystemAdmin && <Route path="/system" element={<SystemPage />} />}
          <Route path="/account/password" element={<SetPasswordPage mode="change" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  );
}

// The service worker keeps the app's own files for fast repeat visits and shows an offline page
// when there's no connection. Only in production builds, so local development always loads fresh code.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Not fatal: the app works the same without it.
    });
  });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthProvider>
          <UiProvider>
            <Shell />
          </UiProvider>
        </AuthProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
