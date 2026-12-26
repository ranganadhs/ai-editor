import { useRef, useState } from 'react';
import type { ZoomStrength } from '../../api';
import { useApi } from '../apiContext';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { Header } from '../components/Header';
import { Segmented } from '../components/Segmented';
import { StateView } from '../components/StateView';
import { Timeline } from '../components/Timeline';
import { formatDuration } from '../format';
import { useAsync } from '../hooks/useAsync';
import { useProject } from '../hooks/useProject';
import type { Route } from '../router';

const size = (bytes: number | null) => (bytes === null ? '—' : bytes < 1_000_000 ? '< 1 MB' : `≈ ${Math.round(bytes / 1_000_000)} MB`);

export function Export({ root, onNavigate }: { root: string; onNavigate: (r: Route) => void }) {
  const api = useApi();
  const project = useProject(root);
  const loaded = useAsync(async () => ({ preview: await api.preview.get(root), url: await api.media.finalUrl(root) }), [api, root]);
  const video = useRef<HTMLVideoElement>(null);
  const [pos, setPos] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [strength, setStrength] = useState<ZoomStrength | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = (e: unknown) => setProblem(e instanceof Error ? e.message : String(e));
  const back = () => onNavigate({ name: 'home' });

  if (loaded.state === 'error' && /Make the clip first/.test(loaded.message)) {
    return (
      <div className="flex h-full flex-col">
        <Header title={project?.name ?? 'Project'} step={4} onBack={back} />
        <div className="p-10">
          <Banner
            title="The clip has not been made yet"
            action={
              <Button
                variant="primary"
                onClick={() =>
                  void api.jobs.makeClip(root).then(() => onNavigate({ name: 'job', root, kind: 'make' }), fail)
                }
              >
                Make the clip
              </Button>
            }
          >
            Approve the script first if you haven’t, then we’ll record the voice and render the video.
          </Banner>
          {problem && <p role="alert" className="mt-3 text-sm text-rec">{problem}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <Header title={project?.name ?? 'Project'} subtitle="Clip ready" tone="ok" step={4} onBack={back} />
      <StateView state={loaded}>
        {({ preview, url }) => {
          const seek = (ms: number) => {
            if (video.current) video.current.currentTime = ms / 1000;
            setPos(ms);
          };
          const current = preview.zooms.findIndex((z) => pos >= z.t && pos < z.t + 2000);
          const next = preview.zooms.find((z) => z.t > pos + 100);
          const prev = [...preview.zooms].reverse().find((z) => z.t < pos - 100);
          const level = strength ?? preview.zoomStrength;
          return (
            <div className="flex min-h-0 flex-1">
              <section className="flex min-w-0 flex-1 flex-col gap-4 overflow-auto p-6">
                <div className="relative overflow-hidden rounded-xl border border-line bg-black">
                  <video
                    ref={video}
                    src={url}
                    className="max-h-[420px] w-full"
                    onTimeUpdate={(e) => setPos(e.currentTarget.currentTime * 1000)}
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                    onEnded={() => setPlaying(false)}
                  />
                  {current >= 0 && (
                    <span className="absolute left-4 top-4 rounded-full border border-cyan/50 bg-bg/80 px-3 py-1 text-xs text-cyan">
                      {`Zoom moment ${current + 1} of ${preview.zooms.length} · ${preview.zooms[current].scale.toFixed(1)}×`}
                    </span>
                  )}
                </div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <Button
                      variant="primary"
                      aria-label={playing ? 'Pause' : 'Play'}
                      className="!h-10 !w-10 !rounded-full !p-0"
                      onClick={() => {
                        if (playing) {
                          video.current?.pause();
                          setPlaying(false);
                        } else {
                          void video.current?.play();
                          setPlaying(true);
                        }
                      }}
                    >
                      {playing ? '❚❚' : '▶'}
                    </Button>
                    <span className="font-mono text-sm">{`${formatDuration(pos)} / ${formatDuration(preview.durationMs)}`}</span>
                  </div>
                  <div className="flex gap-2">
                    <Button disabled={!prev} onClick={() => prev && seek(prev.t)}>Previous zoom</Button>
                    <Button disabled={!next} onClick={() => next && seek(next.t)}>Next zoom</Button>
                  </div>
                </div>
                <Timeline preview={preview} positionMs={pos} onSeek={seek} />
              </section>

              <aside className="flex w-[340px] shrink-0 flex-col gap-5 border-l border-line bg-surface p-6">
                <h2 className="text-lg font-semibold">Export</h2>
                <div>
                  <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Zoom strength</p>
                  <Segmented
                    label="Zoom strength"
                    value={level}
                    options={[{ value: 'subtle', label: 'Subtle' }, { value: 'balanced', label: 'Balanced' }, { value: 'punchy', label: 'Punchy' }]}
                    onChange={(v) => {
                      setStrength(v);
                      void api.settings.set(root, { zoomStrength: v }).then(() => api.jobs.rerender(root)).then(() => onNavigate({ name: 'job', root, kind: 'rerender' }), fail);
                    }}
                  />
                  <p className="mt-2 text-xs text-muted">Changing this re-renders in about 20 seconds.</p>
                </div>
                <dl className="divide-y divide-line text-sm">
                  {([['Resolution', `${preview.resolution.width} × ${preview.resolution.height}`], ['Format', 'MP4 · H.264'], ['Frame rate', `${preview.fps} fps`], ['Estimated size', size(preview.sizeBytes)]] as const).map(([k, v]) => (
                    <div key={k} className="flex justify-between py-2.5"><dt className="text-muted">{k}</dt><dd className="font-mono">{v}</dd></div>
                  ))}
                </dl>
                {problem && <Banner tone="error">{problem}</Banner>}
                {saved && <p className="text-sm text-ok">{`Saved to ${saved}`}</p>}
                <div className="mt-auto flex flex-col gap-2">
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => {
                      setBusy(true);
                      setProblem(null);
                      void api.media
                        .export(root)
                        .then((r) => 'saved' in r && setSaved(r.saved), fail)
                        .finally(() => setBusy(false));
                    }}
                  >
                    Export MP4
                  </Button>
                  <Button onClick={() => void api.projects.reveal(saved ?? root)}>Show in Finder</Button>
                  <Button variant="ghost" onClick={() => onNavigate({ name: 'record' })}>Start a new recording</Button>
                </div>
              </aside>
            </div>
          );
        }}
      </StateView>
    </div>
  );
}
