import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { TranslationProvider } from './i18n';
import ProtectedRoute from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';
import BuddyLoader from './components/BuddyLoader';
import { ViewerRouteFallback } from './components/ViewerSkeleton';
import { FeedbackProvider } from './components/feedback';
import ThemeSwitcher from './components/dev/ThemeSwitcher'; // dev-only theme preview + auth bypass

// Lazy-loaded pages
const Login = lazy(() => import('./pages/login/Login'));
const Register = lazy(() => import('./pages/register/Register'));
const Home = lazy(() => import('./pages/home/Home'));
const Viewer = lazy(() => import('./pages/viewer/Viewer'));
const Review = lazy(() => import('./pages/review/Review'));

const Mypage = lazy(() => import('./pages/mypage/Mypage'));
const Settings = lazy(() => import('./pages/settings/Settings'));
const Onboarding = lazy(() => import('./pages/onboarding/Onboarding'));
const YouTubeViewer = lazy(() => import('./pages/youtube-viewer/YouTubeViewer'));
const ForgotPassword = lazy(() => import('./pages/forgot-password/ForgotPassword'));
const Terms = lazy(() => import('./pages/terms/Terms'));
const Privacy = lazy(() => import('./pages/privacy/Privacy'));

// Unknown URL: send authenticated users home, everyone else to login,
// so a typo/bookmark doesn't look like a lost session to a logged-in user.
function NotFoundRedirect() {
  const { isAuthenticated, loading } = useAuth();
  if (loading) return <BuddyLoader fullScreen />;
  return <Navigate to={isAuthenticated ? '/' : '/login'} replace />;
}

function App() {
  return (
    <ErrorBoundary>
      <TranslationProvider>
      <FeedbackProvider>
        <AuthProvider>
          <BrowserRouter>
          <Suspense fallback={<BuddyLoader fullScreen />}>
          <Routes>
          {/* Public Routes */}
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/privacy" element={<Privacy />} />

          {/* Protected Routes */}
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <Home />
              </ProtectedRoute>
            }
          />
          <Route
            path="/viewer/:id"
            element={
              <ProtectedRoute>
                {/* Opening a source shows its skeleton (with a back button) from the first
                    frame, even while the viewer's code is still on its way. */}
                <Suspense fallback={<ViewerRouteFallback />}>
                  <Viewer />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/review"
            element={
              <ProtectedRoute>
                <Review />
              </ProtectedRoute>
            }
          />


          <Route
            path="/mypage"
            element={
              <ProtectedRoute>
                <Mypage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/settings"
            element={
              <ProtectedRoute>
                <Settings />
              </ProtectedRoute>
            }
          />
          <Route
            path="/onboarding"
            element={
              <ProtectedRoute>
                <Onboarding />
              </ProtectedRoute>
            }
          />

          <Route
            path="/youtube/:id"
            element={
              <ProtectedRoute>
                <Suspense fallback={<ViewerRouteFallback video />}>
                  <YouTubeViewer />
                </Suspense>
              </ProtectedRoute>
            }
          />

          {/* Catch-all route */}
          <Route path="*" element={<NotFoundRedirect />} />
          </Routes>
          </Suspense>
          </BrowserRouter>
        </AuthProvider>
      </FeedbackProvider>
      </TranslationProvider>
      {import.meta.env.DEV && <ThemeSwitcher />}
    </ErrorBoundary>
  );
}

export default App;
