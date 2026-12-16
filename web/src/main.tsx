import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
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
import { AttentionBadge, AttentionPage } from './pages/AttentionPage';
import {
  ForgotPasswordPage,
  LandingPage,
  OnboardingPage,
  SetPasswordPage,
  SignInPage,
  SignUpPage,
} from './pages/AccountPages';
import { BrandMark } from './components/Brand';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1 } } });

function Centered({ children }: { children: React.ReactNode }) {
  return <main id="main" className="centered">{children}</main>;
}

function Shell() {
  const { loading, configError, session, user, needsOnboarding, recovery, signOut } = useAuth();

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
      <header className="app-header">
        <span className="brand"><BrandMark size={28} /> {user.organizationName}</span>
        <nav aria-label="Main">
          {sup ? (
            <>
              <NavLink to="/" end>Schedule</NavLink>
              <NavLink to="/attention">Needs attention <AttentionBadge /></NavLink>
              <NavLink to="/workers">Workers</NavLink>
              <NavLink to="/templates">Templates</NavLink>
              <NavLink to="/reports">Reports</NavLink>
              <NavLink to="/punches">Time punches</NavLink>
              <NavLink to="/time-off">Time off</NavLink>
              <NavLink to="/shift-requests">Shift requests</NavLink>
              <NavLink to="/activity">Activity</NavLink>
              <NavLink to="/settings">Settings</NavLink>
              <NavLink to="/admins">Admins</NavLink>
            </>
          ) : (
            <NavLink to="/" end>My shifts</NavLink>
          )}
        </nav>
        <span>{user.name} ({sup ? 'Admin' : 'Worker'})</span>
        <NavLink to="/account/password" className="header-link">Change password</NavLink>
        <button className="link" onClick={() => void signOut()}>Sign out</button>
      </header>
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
            </>
          ) : (
            <Route path="/" element={<MyShiftsPage />} />
          )}
          <Route path="/account/password" element={<SetPasswordPage mode="change" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  );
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
