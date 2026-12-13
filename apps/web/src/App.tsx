import { Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { ToastHost } from './components/ui'
import { TaskNotificationProvider } from './components/TaskNotifications'
import PortalLayout from './layouts/PortalLayout'
import ConsoleLayout from './layouts/ConsoleLayout'
import HomePage from './pages/portal/HomePage'
import ViewerPage from './pages/portal/ViewerPage'
import ReportPrintPage from './pages/portal/ReportPrintPage'
import SessionGate from './components/SessionGate'
import DashboardPage from './pages/console/DashboardPage'
import CmsPage from './pages/console/CmsPage'
import SlidesPage from './pages/console/SlidesPage'
import DatasetsPage from './pages/console/DatasetsPage'
import DatasetCenter from './pages/console/DatasetCenter'
import ModelCatalogPage from './pages/console/ModelCatalogPage'
import VersionHistory from './pages/console/VersionHistory'
import TrainingCenter from './pages/console/TrainingCenter'
import EvaluationCenter from './pages/console/EvaluationCenter'
import ReleaseCenter from './pages/console/ReleaseCenter'
import ModelsPage from './pages/console/ModelsPage'
import JobsPage from './pages/console/JobsPage'
import UsersPage from './pages/console/UsersPage'
import { I18nProvider } from './lib/i18n'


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
            <Route path="/console" element={<ConsoleLayout />}>
              <Route index element={<DashboardPage />} />
              <Route path="cms" element={<CmsPage />} />
              <Route path="viewer" element={<ViewerPage workbench />} />
              <Route path="slides" element={<SlidesPage />} />
              <Route path="datasets" element={<DatasetsPage />} />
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
              <Route path="models" element={<ModelsPage />} />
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
