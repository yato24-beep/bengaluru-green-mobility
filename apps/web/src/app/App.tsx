import { Route, Routes } from 'react-router-dom';
import { PlannerPage } from '../pages/Planner';
import { AdminPage } from '../pages/Admin';
import { NotFoundPage } from '../pages/NotFound';

export function App() {
  return (
    <Routes>
      <Route path="/" element={<PlannerPage />} />
      <Route path="/admin" element={<AdminPage />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );
}
