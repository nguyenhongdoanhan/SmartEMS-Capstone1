import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout";
import Ambulances from "./pages/Ambulances";
import Analytics from "./pages/Analytics";
import Dashboard from "./pages/Dashboard";
import Emergencies from "./pages/Emergencies";
import Hospitals from "./pages/Hospitals";
import Login from "./pages/Login";
import Stations from "./pages/Stations";
import Users from "./pages/Users";
import { useStore } from "./store";

/** Everything except /login needs a session; without one the user is sent to log in. */
function RequireAuth({ children }) {
  const token = useStore((s) => s.token);
  if (!token) return <Navigate to="/login" replace />;
  return children;
}

export default function App() {
  const token = useStore((s) => s.token);

  return (
    <Routes>
      <Route path="/login"
             element={token ? <Navigate to="/" replace /> : <Login />} />
      <Route element={<RequireAuth><Layout /></RequireAuth>}>
        <Route path="/" element={<Dashboard />} />
        <Route path="/emergencies" element={<Emergencies />} />
        <Route path="/ambulances" element={<Ambulances />} />
        <Route path="/hospitals" element={<Hospitals />} />
        <Route path="/stations" element={<Stations />} />
        <Route path="/users" element={<Users />} />
        <Route path="/analytics" element={<Analytics />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
