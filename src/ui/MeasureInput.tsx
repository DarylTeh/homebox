import { useEffect, useId, useState } from 'react';
import type { Measurement, UnitSystem } from '../domain/types';
import { formatInput, formatLength, parseLength } from '../domain/units';
import { measureState, type Range } from '../domain/validation';
import { useStore } from '../data/store';
import { entered } from '../domain/factory';
import { useUnit } from './common';

const STATE_BADGE = {
  missing: ['warn', 'Needed'],
  estimate: ['warn', 'Estimate'],
  invalid: ['bad', 'Not possible'],
  unusual: ['warn', 'Unusual'],
  ok: ['ok', 'Measured'],
} as const;

/**
 * One measured dimension. A typed value counts as a measurement by the
 * person typing it. An estimate (from video processing or a rough drag) is
 * shown as such and must be explicitly confirmed or replaced.
 */
export function MeasureInput({
  label, letter, value, onChange, system, range, hint, onFocus, focused, copyFrom,
}: {
  label: string;
  letter?: string;
  value: Measurement;
  onChange: (m: Measurement) => void;
  system: UnitSystem;
  range: Range;
  hint?: string;
  onFocus?: () => void;
  focused?: boolean;
  /** Offer a one-tap "same as wall X" when the opposite wall is measured. */
  copyFrom?: { label: string; mm: number } | null;
}) {
  const unit = useUnit(system);
  const userId = useStore((s) => s.user?.id ?? '');
  const id = useId();
  const [text, setText] = useState(formatInput(value.mm, unit));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setText(formatInput(value.mm, unit));
    setError(null);
  }, [value.mm, unit]);

  const state = measureState(value, range);
  const [tone, badge] = STATE_BADGE[state];

  const commitText = () => {
    const t = text.trim();
    if (!t) {
      if (value.mm !== null) onChange({ mm: null, source: 'none', verified: false });
      setError(null);
      return;
    }
    const mm = parseLength(t, unit);
    if (mm === null || mm < 0 || (mm === 0 && range.hardMin > 0)) {
      setError(`Enter a number in ${unit}${system === 'imperial' ? ` (for example 11' 6")` : ''}.`);
      return;
    }
    setError(null);
    if (mm !== value.mm || !value.verified) onChange(entered(mm, userId));
  };

  return (
    <div className={`measure${focused ? ' focused' : ''}`}>
      {letter ? <span className="letter" aria-hidden="true">{letter}</span> : <span />}
      <div>
        <label htmlFor={id} className="label">{label}</label>
        <div className="entry">
          <input
            id={id}
            className="input"
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="next"
            value={text}
            placeholder={value.source === 'estimate' && value.mm ? `~${formatInput(value.mm, unit)}` : ''}
            aria-invalid={!!error || state === 'invalid'}
            aria-describedby={`${id}-note`}
            onChange={(e) => setText(e.target.value)}
            onFocus={(e) => {
              e.target.select();
              onFocus?.();
            }}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                commitText();
                // Move to the next measurement field, like a spreadsheet.
                const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('.measure input'));
                inputs[inputs.indexOf(e.currentTarget) + 1]?.focus();
              }
            }}
          />
          <span className="unit">{unit}</span>
        </div>
      </div>
      <span className={`badge ${tone} state`}>{badge}</span>
      <div className="note" id={`${id}-note`}>
        {error && <span style={{ color: 'var(--bad)' }}>{error}</span>}
        {!error && state === 'missing' && (
          <>
            {hint}
            {copyFrom && (
              <div>
                <button className="btn sm" onClick={() => onChange(entered(copyFrom.mm, userId))}>
                  I measured it: same as {copyFrom.label} ({formatLength(copyFrom.mm, system)})
                </button>
              </div>
            )}
          </>
        )}
        {!error && state === 'estimate' && (
          <>
            This is a rough estimate, not a measurement. Measure it and type the value.
            <div>
              <button className="btn sm" onClick={() => onChange(entered(value.mm!, userId))}>
                I measured it: {formatLength(value.mm, system)} is right
              </button>
            </div>
          </>
        )}
        {!error && state === 'invalid' && <>That value is not possible here. Check the unit ({unit}) and re-enter it.</>}
        {!error && state === 'unusual' && (
          <>
            {formatLength(value.mm, system)} is outside the usual range. Re-measure, or confirm it.
            <div>
              <button className="btn sm" onClick={() => onChange({ ...value, unusualAck: true })}>
                Yes, {formatLength(value.mm, system)} is correct
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
