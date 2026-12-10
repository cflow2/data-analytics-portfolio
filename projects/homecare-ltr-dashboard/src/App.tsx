import { createHashRouter, Navigate, RouterProvider } from 'react-router';
import { AppShell } from '@/components/layout/AppShell';
import { CommandCenter } from '@/pages/CommandCenter';
import { DataManager } from '@/pages/DataManager';
import { Settings } from '@/pages/Settings';
import { Placeholder } from '@/pages/Placeholder';
import { LtrTrends } from '@/pages/LtrTrends';
import { RegionalDrilldown } from '@/pages/RegionalDrilldown';
import { Detractors } from '@/pages/Detractors';
import { FollowupAging } from '@/pages/FollowupAging';
import { DirectorSnapshot } from '@/pages/DirectorSnapshot';
import { Invested } from '@/pages/Invested';
import { DetractorTracker } from '@/pages/DetractorTracker';
import { Attributes } from '@/pages/Attributes';
import { VocThemes } from '@/pages/VocThemes';
import { Insights } from '@/pages/Insights';
import { ReviewQueue } from '@/pages/ReviewQueue';
import { Ask } from '@/pages/Ask';
import { DailyPulse } from '@/pages/DailyPulse';
import { LtrSlide } from '@/pages/LtrSlide';
import { Subscriptions } from '@/pages/Subscriptions';
import { VocHub } from '@/pages/VocHub';
import { SCREENS } from '@/screens';

const BUILT: Record<string, () => JSX.Element> = {
  '/': VocHub, '/command': CommandCenter, '/trends': LtrTrends, '/regions': RegionalDrilldown, '/detractors': Detractors, '/tracker': DetractorTracker, '/followup': FollowupAging, '/attributes': Attributes,
  '/voc': VocThemes, '/insights': Insights, '/review': ReviewQueue, '/ask': Ask, '/slide': LtrSlide, '/subscriptions': Subscriptions, '/pulse': DailyPulse, '/invested': Invested, '/snapshot': DirectorSnapshot,
  '/data': DataManager, '/settings': Settings,
};

const router = createHashRouter([
  {
    path: '/',
    element: <AppShell />,
    children: [
      ...SCREENS.map((s) => {
        const C = BUILT[s.path] ?? Placeholder;
        return s.path === '/' ? { index: true, element: <C /> } : { path: s.path.slice(1), element: <C /> };
      }),
      // The Hub used to live at /hub; keep old links working.
      { path: 'hub', element: <Navigate to="/" replace /> },
      { path: '*', element: <Placeholder /> },
    ],
  },
]);

export function App() {
  return <RouterProvider router={router} />;
}
