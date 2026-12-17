import type { ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';

// Games, Learning and Awards used to be tabs on /store. Old bookmarks and
// already-sent notifications still point at /store?tab=..., so send them to
// where those things live now. Anything else (prizes, deep links) renders the
// Store as before.
export default function StoreRouteGate({ children }: { children: ReactNode }) {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  if (tab === 'games' || tab === 'learning') return <Navigate to={`/play?tab=${tab}`} replace />;
  if (tab === 'awards') return <Navigate to="/profile?tab=awards" replace />;
  return <>{children}</>;
}
