import { useState } from 'react';
import { Link, NavLink, useNavigate, useParams } from 'react-router-dom';
import type { ID } from '../../domain/types';
import { issuesByStep, STEP_LABEL, type Issue, type SetupStep } from '../../domain/validation';
import { now } from '../../domain/factory';
import { commit, currentIds, notify, useStore } from '../../data/store';
import { useModel, type Model } from '../../data/hooks';
import { Icon } from '../../ui/common';
import { CaptureStep } from './CaptureStep';
import { RoomFrames, RoomsStep } from './RoomsStep';
import { RoomMeasure } from './RoomMeasure';
import { ConnectionsStep } from './ConnectionsStep';
import { StorageStep } from './StorageStep';
import { PlanBuilder } from './PlanBuilder';
import { PhotoStep } from './PhotoStep';

const VIDEO_STEPS: SetupStep[] = ['capture', 'rooms', 'measure', 'connections', 'storage'];
const PLAN_STEPS: SetupStep[] = ['layout', 'photos', 'storage'];
const stepsFor = (mode: string | undefined): SetupStep[] => (mode === 'plan' ? PLAN_STEPS : VIDEO_STEPS);

function MeasureStep({ model }: { model: Model }) {
  const { rooms, issues } = model;
  const todo = (id: ID) => issues.filter((i) => i.step === 'measure' && i.roomId === id);
  const firstTodo = rooms.find((r) => todo(r.id).length > 0) ?? rooms[0];
  const [roomId, setRoomId] = useState<ID | null>(firstTodo?.id ?? null);
  const room = rooms.find((r) => r.id === roomId) ?? firstTodo;
  if (!room) return <div className="callout">Record the walk-through first.</div>;
  const next = rooms.find((r) => r.id !== room.id && todo(r.id).length > 0);
  const left = todo(room.id).length;

  return (
    <div className="stack lg">
      <p className="muted" style={{ margin: 0 }}>
        Measure each room now with a tape or laser measure and type the numbers in. The video cannot give reliable dimensions, so every wall and the ceiling height must be entered by you.
      </p>
      <div className="row" role="tablist" aria-label="Rooms">
        {rooms.map((r) => {
          const n = todo(r.id).length;
          return (
            <button key={r.id} role="tab" aria-selected={r.id === room.id} aria-pressed={r.id === room.id} className="btn sm" onClick={() => setRoomId(r.id)}>
              {r.name} {n === 0 ? <Icon name="check" size={14} /> : <span className="badge warn">{n}</span>}
            </button>
          );
        })}
      </div>
      <section className="card raised stack" aria-label={`Measure ${room.name}`}>
        <div className="row between">
          <h2 style={{ margin: 0 }}>{room.name}</h2>
          {left === 0 ? <span className="badge ok"><Icon name="check" size={14} /> All measured</span> : <span className="badge warn">{left} left</span>}
        </div>
        <RoomFrames roomId={room.id} version={room.scanVersion} />
        <RoomMeasure key={room.id} model={model} room={room} issues={todo(room.id)} />
        {left === 0 && next && (
          <div><button className="btn primary" onClick={() => { setRoomId(next.id); window.scrollTo?.(0, 0); }}>Next: {next.name} <Icon name="right" size={18} /></button></div>
        )}
      </section>
    </div>
  );
}

function IssueList({ issues, step }: { issues: Issue[]; step: SetupStep }) {
  if (!issues.length) return null;
  return (
    <div className="stack">
      {issues.slice(0, 8).map((i) => (
        <div className="issue" key={i.id}><span>{i.message}</span><span className="fix">{i.fix}</span></div>
      ))}
      {issues.length > 8 && <span className="small muted">and {issues.length - 8} more in the {STEP_LABEL[step]} step…</span>}
    </div>
  );
}

function ReviewStep({ model }: { model: Model }) {
  const { house, issues, rooms, connections, objects } = model;
  const { houseId, userId } = currentIds();
  const navigate = useNavigate();
  const by = issuesByStep(issues);
  const STEPS = stepsFor(house!.setup.mode);
  const plan = house!.setup.mode === 'plan';
  const complete = house!.setup.status === 'complete';

  const finish = () => {
    // Re-checked here: this is the only place a house becomes "complete".
    if (issues.length) {
      notify('Some required steps are still open.', 'warn');
      return;
    }
    commit([{ type: 'house', id: houseId, patch: { setup: { ...house!.setup, status: 'complete', completedAt: now(), completedBy: userId } } }]);
    notify('House setup complete. Search and inventory are unlocked.', 'success');
    navigate(`/h/${houseId}/home`);
  };

  return (
    <div className="stack lg">
      {issues.length === 0 ? (
        <section className="callout ok stack">
          <h2><Icon name="check" /> {plan ? 'Everything is ready' : 'Everything is measured and confirmed'}</h2>
          <p style={{ margin: 0 }}>{rooms.length} rooms, {connections.length} doorways, {objects.length} storage pieces.</p>
          {!complete && <div><button className="btn primary lg" onClick={finish}>Complete house setup</button></div>}
          {complete && <div><Link className="btn primary" to={`/h/${houseId}/home`}>Open the house</Link></div>}
        </section>
      ) : (
        <section className="callout stack">
          <h2>{issues.length} thing{issues.length === 1 ? '' : 's'} left before the house is ready</h2>
          <p style={{ margin: 0 }}>
            {plan
              ? 'Your progress is saved as a draft, and you can come back at any time. Search, the house model and inventory unlock once every room is drawn, named, has a door and has its photo.'
              : 'Your progress is saved as a draft, and you can come back at any time. Search, the house model and inventory unlock once every room is recorded, measured and connected — measurements cannot be skipped or left for later.'}
          </p>
        </section>
      )}
      {STEPS.filter((s) => by[s].length > 0).map((s) => (
        <section key={s} className="card stack">
          <div className="row between">
            <h3 style={{ margin: 0 }}>{STEP_LABEL[s]}</h3>
            <Link className="btn sm" to={`/h/${houseId}/setup/${s}`}>Fix {by[s].length}</Link>
          </div>
          <IssueList issues={by[s]} step={s} />
        </section>
      ))}
    </div>
  );
}

export function SetupPage() {
  const model = useModel();
  const params = useParams();
  const pending = useStore((s) => s.pending);
  const { house, issues } = model;
  const by = issuesByStep(issues);
  const STEPS = stepsFor(house?.setup.mode);
  const firstOpen = STEPS.find((s) => by[s].length > 0);
  // Choose the starting step once. After that the step only changes when the user moves on,
  // never by itself because the current step happened to become complete.
  const [entry] = useState<SetupStep | 'review'>(() => firstOpen ?? 'review');
  if (!house) return null;
  const step = (params.step as SetupStep | 'review' | undefined) ?? entry;
  const complete = house.setup.status === 'complete';
  const total = STEPS.length;
  // Capture gates the later steps' usefulness but not access: a draft can be filled in any order.
  const base = `/h/${house.id}/setup`;
  // A step with nothing to check yet (no rooms recorded) is not "done".
  const stepDone = (s: SetupStep) => by[s].length === 0 && (s === 'capture' || model.rooms.length > 0);

  return (
    <div className="page stack">
      <div className="row between">
        <div>
          <h1 style={{ marginBottom: 0 }}>{complete ? 'House setup' : 'Set up your house'}</h1>
          <p className="muted small" style={{ margin: 0 }}>
            {complete
              ? issues.length ? `Setup was completed, but ${issues.length} thing${issues.length === 1 ? ' needs' : 's need'} attention after later changes.` : house.setup.mode === 'plan' ? 'Setup is complete. You can still change rooms, doors and photos here.' : 'Setup is complete. You can still re-record or re-measure rooms here.'
              : `Incomplete draft — ${issues.length} thing${issues.length === 1 ? '' : 's'} left. Saved on this device${pending ? ' (syncing…)' : ''}.`}
          </p>
        </div>
        {complete && <span className="badge ok">Complete</span>}
      </div>
      <nav className="steps" aria-label="Setup steps">
        {STEPS.map((s, i) => (
          <NavLink key={s} to={`${base}/${s}`} className={() => `${step === s ? 'active ' : ''}${stepDone(s) ? 'done' : 'todo'}`} aria-current={step === s ? 'step' : undefined}>
            <span className="n">{stepDone(s) ? <Icon name="check" size={14} /> : i + 1}</span>
            {STEP_LABEL[s]}
            {by[s].length > 0 && <span className="small muted">{by[s].length} left</span>}
          </NavLink>
        ))}
        <NavLink to={`${base}/review`} className={() => `${step === 'review' ? 'active ' : ''}${issues.length ? '' : 'done'}`}>
          <span className="n">{issues.length ? total + 1 : <Icon name="check" size={14} />}</span>
          Finish
        </NavLink>
      </nav>

      {step === 'layout' && <PlanBuilder model={model} />}
      {step === 'photos' && <PhotoStep model={model} />}
      {step === 'capture' && <CaptureStep model={model} />}
      {step === 'rooms' && <RoomsStep model={model} />}
      {step === 'measure' && <MeasureStep model={model} />}
      {step === 'connections' && <ConnectionsStep model={model} />}
      {step === 'storage' && <StorageStep model={model} />}
      {step === 'review' && <ReviewStep model={model} />}

      {step !== 'review' && (
        <div className="row between" style={{ marginTop: '0.5rem' }}>
          <span className="small muted">{by[step as SetupStep]?.length ? `${by[step as SetupStep].length} left in this step` : 'This step is done.'}</span>
          <Link className="btn" to={`${base}/${STEPS[STEPS.indexOf(step as SetupStep) + 1] ?? 'review'}`}>
            {STEPS[STEPS.indexOf(step as SetupStep) + 1] ? `Next: ${STEP_LABEL[STEPS[STEPS.indexOf(step as SetupStep) + 1]]}` : 'Review and finish'} <Icon name="right" size={18} />
          </Link>
        </div>
      )}
    </div>
  );
}
