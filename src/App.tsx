import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { openHouse, useStore } from './data/store';
import { useHouse } from './data/hooks';
import { Notices } from './ui/common';
import { Shell } from './ui/Shell';
import { HousesPage } from './features/houses/HousesPage';
import { JoinPage } from './features/houses/JoinPage';
import { SetupPage } from './features/setup/SetupPage';
import { InventoryPage } from './features/inventory/InventoryPage';
import { RestockPage } from './features/inventory/RestockPage';
import { SharingPage } from './features/sharing/SharingPage';
import { SettingsPage } from './features/settings/SettingsPage';

const HomePage = lazy(() => import('./features/model/HomePage'));

function HouseGate() {
  const { houseId } = useParams();
  const navigate = useNavigate();
  const open = useStore((s) => s.houseId);
  const user = useStore((s) => s.user);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!houseId || !user) return;
    let alive = true;
    void openHouse(houseId).then((ok) => {
      if (alive && !ok) setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [houseId, user]);

  // Closed from elsewhere (removed from the house, signed out).
  useEffect(() => {
    if (failed) navigate('/', { replace: true });
  }, [failed, navigate]);

  if (!user) return <Navigate to="/" replace />;
  if (open !== houseId) return <div className="spin" role="status" aria-label="Loading house" />;
  return <HouseRoutes />;
}

function HouseRoutes() {
  const house = useHouse();
  if (!house) return <Navigate to="/" replace />;
  const complete = house.setup.status === 'complete';
  // Search, the model and inventory stay locked until the measurement gate is passed.
  const root = `/h/${house.id}`;
  const gated = (el: React.ReactNode) => (complete ? el : <Navigate to={`${root}/setup`} replace />);
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<Navigate to={`${root}/${complete ? 'home' : 'setup'}`} replace />} />
        <Route path="setup/:step?" element={<SetupPage />} />
        <Route path="home" element={gated(<Suspense fallback={<div className="spin" />}><HomePage /></Suspense>)} />
        <Route path="inventory" element={gated(<InventoryPage />)} />
        <Route path="restock" element={gated(<RestockPage />)} />
        <Route path="sharing" element={<SharingPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to={root} replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  const ready = useStore((s) => s.ready);
  if (!ready) return <div className="spin" role="status" aria-label="Loading HomeBox" />;
  return (
    <>
      <Routes>
        <Route path="/" element={<HousesPage />} />
        <Route path="/join/:code?" element={<JoinPage />} />
        <Route path="/h/:houseId/*" element={<HouseGate />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Notices />
    </>
  );
}
