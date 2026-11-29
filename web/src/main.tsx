import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from './auth';
import { UiProvider } from './components/ui';
import { SchedulePage } from './pages/SchedulePage';
import { WorkersPage } from './pages/WorkersPage';
import { TemplatesPage } from './pages/TemplatesPage';
import { ActivityPage, LoginPage, MyShiftsPage, ReportsPage, SettingsPage } from './pages/OtherPages';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { AdminsPage } from './pages/AdminsPage';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1 } } });

function Shell() {
  const { user, loading, logout } = useAuth();
  if (loading) return <p style={{ padding: 16 }}>Loading…</p>;
  if (!user) {
    return (
      <main id="main">
        <Routes>
          <Route path="*" element={<LoginPage />} />
        </Routes>
      </main>
    );
  }
  // A shared or temporary password must be replaced before anything else is shown.
  if (user.mustChangePassword) {
    return (
      <main id="main">
        <ChangePasswordPage forced />
      </main>
    );
  }
  const sup = user.role === 'SUPERVISOR';
  return (
    <>
      <a href="#main" className="skip-link">Skip to content</a>
      <header className="app-header">
        <span className="brand">🕒 24/7 Shift Scheduler</span>
        <nav aria-label="Main">
          {sup ? (
            <>
              <NavLink to="/" end>Schedule</NavLink>
              <NavLink to="/workers">Workers</NavLink>
              <NavLink to="/templates">Templates</NavLink>
              <NavLink to="/reports">Reports</NavLink>
              <NavLink to="/activity">Activity</NavLink>
              <NavLink to="/settings">Rules</NavLink>
              <NavLink to="/admins">Admins</NavLink>
            </>
          ) : (
            <NavLink to="/" end>My shifts</NavLink>
          )}
        </nav>
        <span>{user.name} ({sup ? 'Supervisor' : 'Worker'})</span>
        <NavLink to="/account/password" className="header-link">Change password</NavLink>
        <button className="link" onClick={logout}>Sign out</button>
      </header>
      <main id="main">
        <Routes>
          {sup ? (
            <>
              <Route path="/" element={<SchedulePage />} />
              <Route path="/workers" element={<WorkersPage />} />
              <Route path="/templates" element={<TemplatesPage />} />
              <Route path="/reports" element={<ReportsPage />} />
              <Route path="/activity" element={<ActivityPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/admins" element={<AdminsPage />} />
            </>
          ) : (
            <Route path="/" element={<MyShiftsPage />} />
          )}
          <Route path="/account/password" element={<ChangePasswordPage />} />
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
