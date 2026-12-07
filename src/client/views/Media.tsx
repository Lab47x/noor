import { useWs } from '../App';
import { AssetTile, type Asset } from '../components/thread';
import { Empty, ErrorBox, Header, Icon, Loading } from '../components/ui';
import { COMING_SOON, VIDEO_COMING_SOON, VIDEO_ENABLED } from '../../shared/domain';
import { useApi } from '../lib/api';

const TITLE = { images: 'Image generation', video: 'Video generation', audio: 'Audio' } as const;
const KIND = { images: 'image', video: 'video', audio: 'audio' } as const;

/** Everything generated, recorded or imported in the workspace, newest first, with its provenance. */
export function MediaView({ kind }: { kind: 'images' | 'video' | 'audio' }) {
  const { ws } = useWs();
  const { data, error } = useApi<Asset[]>(`/api/workspaces/${ws.slug}/assets?kind=${KIND[kind]}`);
  if (kind === 'video' && !VIDEO_ENABLED) {
    return (
      <>
        <Header crumbs={[TITLE[kind]]} right={<span className="soon">{COMING_SOON}</span>} />
        <div className="body">
          <div className="soon-note" role="status"><Icon name="clapperboard" /><div><b>{COMING_SOON}</b><p>{VIDEO_COMING_SOON} Each still gets a slow camera move in the edit, so scenes still feel alive.</p></div></div>
        </div>
      </>
    );
  }
  return (
    <>
      <Header crumbs={[TITLE[kind]]} />
      <div className="subbar"><span className="dimmer" style={{ fontSize: 12.5 }}>{kind === 'audio' ? 'Voices, sound effects, music and recitation recordings. Recitation is only ever recorded or imported by a person.' : 'Every candidate keeps its prompt, model and the thread that made it.'}</span></div>
      <div className="body">
        {error ? <ErrorBox error={error} /> : !data ? <Loading /> : !data.length ? <Empty>Nothing here yet. Threads add {kind === 'audio' ? 'audio' : kind} as they run.</Empty> : kind === 'images' ? (
          <div className="gallery" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 12 }}>
            {data.map(a => (
              <div key={a.id} title={[a.prompt, a.model_id, a.project_name].filter(Boolean).join(' · ')}>
                <AssetTile a={a} />
                <div className="dimmer" style={{ fontSize: 11.5, marginTop: 4 }}>{a.project_key}{a.shot_number ? ` · ${a.shot_number}` : ''}{a.stub ? ' · stub' : ''} · {a.status}</div>
              </div>
            ))}
          </div>
        ) : (
          <div className="audios" style={{ maxWidth: 860 }}>
            {data.map(a => (
              <div key={a.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto', gap: 8, alignItems: 'center' }}>
                <AssetTile a={a} />
                <span className="dimmer" style={{ fontSize: 11.5 }}>{a.project_key} · {a.license === 'generated' ? (a.stub ? 'stub' : a.model_id) : a.license === 'user_recording' ? 'recorded' : 'imported'}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
