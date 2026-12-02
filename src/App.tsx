import { useEffect, useState } from 'react';
import { LibraryScreen } from './ui/LibraryScreen';
import { PracticeScreen } from './ui/PracticeScreen';
import { SetupScreen } from './ui/SetupScreen';

// Screens are tied to the address (#/song/<id>), so the phone's back gesture works.
type Route = { screen: 'library' } | { screen: 'setup' } | { screen: 'practice'; id: string };

function routeFromHash(): Route {
  if (location.hash === '#/setup') return { screen: 'setup' };
  const m = location.hash.match(/^#\/song\/(.+)$/);
  return m ? { screen: 'practice', id: decodeURIComponent(m[1]) } : { screen: 'library' };
}

const goBack = () => (history.length > 1 ? history.back() : (location.hash = ''));

export function App() {
  const [route, setRoute] = useState(routeFromHash);
  useEffect(() => {
    const on = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  if (route.screen === 'practice') {
    return <PracticeScreen songId={route.id} onBack={goBack} onSetup={() => (location.hash = '/setup')} />;
  }
  if (route.screen === 'setup') return <SetupScreen onBack={goBack} />;
  return (
    <LibraryScreen
      onOpen={(id) => (location.hash = `/song/${encodeURIComponent(id)}`)}
      onSetup={() => (location.hash = '/setup')}
    />
  );
}
