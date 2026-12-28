import { AppStateProvider } from './context/AppStateContext.jsx';
import { DashboardProvider } from './context/DashboardContext.jsx';
import { NavigationProvider } from './context/NavigationContext.jsx';
import { SpecifyProvider } from './context/SpecifyContext.jsx';
import Header from './components/Header.jsx';
import Sidebar from './components/Sidebar.jsx';
import TabBar from './components/TabBar.jsx';
import ViewShell from './components/ViewShell.jsx';
import DetailPanel from './components/DetailPanel.jsx';
import PageLinks from './components/PageLinks.jsx';
import DashboardConnectionState from './components/DashboardConnectionState.jsx';
import { useDashboard } from './context/DashboardContext.jsx';
import './state/fileTexts.mjs'; // asks before the tab is closed, also if Files was not opened (T-562)
import { usesHostChrome } from './utils/shell.js';

function DashboardShell() {
  const { state } = useDashboard();
  const blocksShell = !state?.connection?.hasData;

  return (
    <>
      <DashboardConnectionState />
      {!blocksShell && (
        <>
          {!usesHostChrome() && <Header />}
          <Sidebar />
          <TabBar />
          <ViewShell />
          <DetailPanel />
          <PageLinks />
        </>
      )}
    </>
  );
}

// SpecifyProvider renders the SpecifyStepper, which reads useDashboard() and
// useNavigation(); it must sit inside both providers or opening the stepper
// throws "useDashboard must be used within DashboardProvider" and unmounts the
// whole tree (found while wiring the T-499 framed Specify surface).
export default function App() {
  return (
    <NavigationProvider>
      <AppStateProvider>
        <DashboardProvider>
          <SpecifyProvider>
            <DashboardShell />
          </SpecifyProvider>
        </DashboardProvider>
      </AppStateProvider>
    </NavigationProvider>
  );
}
