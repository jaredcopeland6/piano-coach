import { useEffect, useState } from 'react';
import { applyUpdate, onUpdateReady, updateReady } from './pwa';
import { LibraryScreen } from './ui/LibraryScreen';
import { PracticeScreen } from './ui/PracticeScreen';
import { SetupScreen } from './ui/SetupScreen';
import { VideoImportScreen } from './ui/VideoImportScreen';

// Screens are tied to the address (#/song/<id>), so the phone's back gesture works.
type Route = { screen: 'library' } | { screen: 'setup' } | { screen: 'video' } | { screen: 'practice'; id: string };

function routeFromHash(): Route {
  if (location.hash === '#/setup') return { screen: 'setup' };
  if (location.hash === '#/video') return { screen: 'video' };
  const m = location.hash.match(/^#\/song\/(.+)$/);
  return m ? { screen: 'practice', id: decodeURIComponent(m[1]) } : { screen: 'library' };
}

const goBack = () => (history.length > 1 ? history.back() : (location.hash = ''));

export function App() {
  const [route, setRoute] = useState(routeFromHash);
  const [update, setUpdate] = useState(updateReady);
  useEffect(() => onUpdateReady(() => setUpdate(true)), []);
  useEffect(() => {
    const on = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const screen =
    route.screen === 'practice' ? (
      <PracticeScreen songId={route.id} onBack={goBack} onSetup={() => (location.hash = '/setup')} />
    ) : route.screen === 'setup' ? (
      <SetupScreen onBack={goBack} />
    ) : route.screen === 'video' ? (
      <VideoImportScreen onBack={goBack} onSaved={(id) => location.replace(`#/song/${encodeURIComponent(id)}`)} />
    ) : (
      <LibraryScreen
        onOpen={(id) => (location.hash = `/song/${encodeURIComponent(id)}`)}
        onSetup={() => (location.hash = '/setup')}
        onVideo={() => (location.hash = '/video')}
      />
    );
  return (
    <>
      {screen}
      {update && (
        <div className="update-banner" role="status">
          <span>A new version of Piano Coach is ready.</span>
          <button className="btn small primary" onClick={applyUpdate}>
            Update now
          </button>
          <button className="btn small ghost" onClick={() => setUpdate(false)} aria-label="Later">
            Later
          </button>
        </div>
      )}
    </>
  );
}
