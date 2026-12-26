import { useDashboard } from '../context/DashboardContext.jsx';
import Button from './Button.jsx';

/**
 * What a view shows while no project is chosen: `children` says what to do. Where the
 * project list lies over the page it is closed at first, so it can be opened from here
 * too (T-543-20); elsewhere dashboard.css hides the button.
 */
export default function NoProject({ children, className = 'flex items-center justify-center h-full text-muted text-sm', ...rest }) {
  const { toggleSidebar } = useDashboard();
  return (
    <div className={`${className} no-project`} {...rest}>
      <span>{children}</span>
      <Button className="no-project-open" variant="secondary" onClick={toggleSidebar}>Show projects</Button>
    </div>
  );
}
