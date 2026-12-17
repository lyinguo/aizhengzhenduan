import { Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { ToastHost, Spinner } from './components/ui'
import { TaskNotificationProvider } from './components/TaskNotifications'
import PortalLayout from './layouts/PortalLayout'
import ConsoleLayout from './layouts/ConsoleLayout'
import HomePage from './pages/portal/HomePage'
import ViewerPage from './pages/portal/ViewerPage'
import ReportPrintPage from './pages/portal/ReportPrintPage'
import SessionGate from './components/SessionGate'
import { lazy, Suspense } from 'react'
import { I18nProvider } from './lib/i18n'


// Keep administration forms and their dependencies off the public viewer's critical path.
const consolePages = () => import('./pages/console/consolePages')
const DashboardPage = lazy(() => consolePages().then(pages => ({ default: pages.DashboardPage })))
const CmsPage = lazy(() => consolePages().then(pages => ({ default: pages.CmsPage })))
const SlidesPage = lazy(() => consolePages().then(pages => ({ default: pages.SlidesPage })))
const DatasetCenter = lazy(() => consolePages().then(pages => ({ default: pages.DatasetCenter })))
const ModelCatalogPage = lazy(() => consolePages().then(pages => ({ default: pages.ModelCatalogPage })))
const VersionHistory = lazy(() => consolePages().then(pages => ({ default: pages.VersionHistory })))
const TrainingCenter = lazy(() => consolePages().then(pages => ({ default: pages.TrainingCenter })))
const EvaluationCenter = lazy(() => consolePages().then(pages => ({ default: pages.EvaluationCenter })))
const ReleaseCenter = lazy(() => consolePages().then(pages => ({ default: pages.ReleaseCenter })))
const JobsPage = lazy(() => consolePages().then(pages => ({ default: pages.JobsPage })))
const UsersPage = lazy(() => consolePages().then(pages => ({ default: pages.UsersPage })))

export default function App() {
  return (
    <I18nProvider>
      <TaskNotificationProvider>
        <Routes>
          <Route element={<SessionGate optional><PortalLayout /></SessionGate>}>
            <Route path="/" element={<HomePage />} />
            <Route path="/viewer" element={<ViewerPage />} />
            <Route path="/viewer/:slideId" element={<ViewerPage />} />
          </Route>
          <Route element={<SessionGate><Outlet /></SessionGate>}>
            <Route path="/login" element={<Navigate to="/console" replace />} />
            <Route path="/console/login" element={<Navigate to="/console" replace />} />
            <Route path="/report-print/:reportId" element={<ReportPrintPage />} />
            <Route path="/console" element={<Suspense fallback={<Spinner />}><ConsoleLayout /></Suspense>}>
              <Route index element={<DashboardPage />} />
              <Route path="cms" element={<CmsPage />} />
              <Route path="viewer" element={<ViewerPage workbench />} />
              <Route path="slides" element={<SlidesPage />} />
              <Route path="datasets" element={<Navigate to="/console/data-center" replace />} />
              <Route path="data-center" element={<DatasetCenter />} />
              <Route path="data-center/:datasetId" element={<DatasetCenter />} />
              <Route path="catalog" element={<ModelCatalogPage />} />
              <Route path="catalog/:modelId" element={<ModelCatalogPage />} />
              <Route path="model-versions" element={<VersionHistory />} />
              <Route path="training" element={<TrainingCenter />} />
              <Route path="training/new" element={<TrainingCenter />} />
              <Route path="training/:runId" element={<TrainingCenter />} />
              <Route path="evaluations" element={<EvaluationCenter />} />
              <Route path="evaluations/:evaluationId" element={<EvaluationCenter />} />
              <Route path="releases" element={<ReleaseCenter />} />
              <Route path="portal-models" element={<ReleaseCenter />} />
              <Route path="models" element={<Navigate to="/console/training" replace />} />
              <Route path="jobs" element={<JobsPage />} />
              <Route path="users" element={<UsersPage />} />
            </Route>
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </TaskNotificationProvider>
      <ToastHost />
    </I18nProvider>
  )
}
