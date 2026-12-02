import { useEffect, useState } from 'react';
import { LibraryScreen } from './ui/LibraryScreen';
import { PracticeScreen } from './ui/PracticeScreen';

// Screens are tied to the address (#/song/<id>), so the phone's back gesture works.
function routeFromHash(): { screen: 'library' } | { screen: 'practice'; id: string } {
  const m = location.hash.match(/^#\/song\/(.+)$/);
  return m ? { screen: 'practice', id: decodeURIComponent(m[1]) } : { screen: 'library' };
}

export function App() {
  const [route, setRoute] = useState(routeFromHash);
  useEffect(() => {
    const on = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  if (route.screen === 'practice') {
    return <PracticeScreen songId={route.id} onBack={() => history.length > 1 ? history.back() : (location.hash = '')} />;
  }
  return <LibraryScreen onOpen={(id) => (location.hash = `/song/${encodeURIComponent(id)}`)} />;
}
