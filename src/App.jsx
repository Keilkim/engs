import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useSearchParams } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { TranslationProvider } from './i18n';
import ProtectedRoute from './components/ProtectedRoute';
import ErrorBoundary from './components/ErrorBoundary';
import AppLinks from './components/AppLinks';
import BuddyLoader from './components/BuddyLoader';
import { ViewerRouteFallback } from './components/ViewerSkeleton';
import { FeedbackProvider } from './components/feedback';
import ThemeSwitcher from './components/dev/ThemeSwitcher'; // dev-only theme preview + auth bypass

// Lazy-loaded pages
const Login = lazy(() => import('./pages/login/Login'));
const WidgetLogin = lazy(() => import('./pages/login/WidgetLogin'));
const Register = lazy(() => import('./pages/register/Register'));
const Home = lazy(() => import('./pages/home/Home'));
const Viewer = lazy(() => import('./pages/viewer/Viewer'));
const Review = lazy(() => import('./pages/review/Review'));
const Words = lazy(() => import('./pages/words/Words'));
const Mypage = lazy(() => import('./pages/mypage/Mypage'));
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

// The review range (/review?library=1) became 내 단어장: old links and bookmarks land there.
function ReviewRoute() {
  const [params] = useSearchParams();
  return params.get('library') === '1' ? <Navigate to="/words" replace /> : <Review />;
}

function App() {
  return (
    <ErrorBoundary>
      <TranslationProvider>
      <FeedbackProvider>
        <AuthProvider>
          <BrowserRouter>
          <AppLinks />
          <Suspense fallback={<BuddyLoader fullScreen />}>
          <Routes>
          {/* Public Routes */}
          <Route path="/login" element={<Login />} />
          <Route path="/widget-login" element={<WidgetLogin />} />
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
                <ReviewRoute />
              </ProtectedRoute>
            }
          />
          <Route
            path="/words"
            element={
              <ProtectedRoute>
                <Words />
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
          {/* Settings now live in 마이. */}
          <Route path="/settings" element={<Navigate to="/mypage" replace />} />
          <Route
            path="/onboarding"
            element={
              <ProtectedRoute>
                <Onboarding />
              </ProtectedRoute>
            }
          />

          {['/youtube/:id', '/video/:id'].map(path => <Route
            key={path} path={path}
            element={
              <ProtectedRoute>
                <Suspense fallback={<ViewerRouteFallback video />}>
                  <YouTubeViewer />
                </Suspense>
              </ProtectedRoute>
            }
          />)}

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
