import { useEffect, useRef, useState, type ReactNode } from 'react';

// One collapsible group for every settings screen. Two jobs the old
// <details>/.panel mix did badly:
//
//  1. Contrast. Every nesting level steps to a different surface (see the
//     .cx rules in index.css), so a group inside a group never melts into
//     the box that holds it - that was the "I can't see the collapsible
//     areas" problem.
//  2. Cost. Children mount the first time a group opens and stay mounted
//     (just hidden) after, so a closed group does no fetching and an open-
//     then-closed one keeps its half-typed state.
//
// Header is a real <button> inside a heading: whole row is the tap target
// (48px tall minimum), aria-expanded/aria-controls wired, keyboard works.
export default function Collapsible({
  title,
  hint,
  badge,
  action,
  locked = false,
  hintClamp = false,
  id,
  defaultOpen = false,
  className = '',
  children,
}: {
  title: ReactNode;
  /** One short line shown under the title while closed (and open). */
  hint?: ReactNode;
  /** Small pill on the right of the header, e.g. a count or "On". */
  badge?: ReactNode;
  /** A control (e.g. an on/off switch) that sits at the right of the header row, outside the toggle button. */
  action?: ReactNode;
  /** No body to show right now: header stays, chevron and toggling go away. */
  locked?: boolean;
  /** Clamp a long hint to two lines. */
  hintClamp?: boolean;
  /** Stable id: lets `#id` in the URL open this group. */
  id?: string;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [openState, setOpen] = useState(() => defaultOpen || (!!id && window.location.hash === `#${id}`));
  const open = openState && !locked;
  const everOpened = useRef(open);
  if (open) everOpened.current = true;
  const rootRef = useRef<HTMLElement>(null);
  const bodyId = id ? `${id}-body` : undefined;

  // A same-page hash link (or a notification landing on /owner#updates)
  // should open the group it points at and bring it into view.
  useEffect(() => {
    if (!id) return;
    const onHash = () => {
      if (window.location.hash === `#${id}`) {
        setOpen(true);
        rootRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    };
    onHash();
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [id]);

  return (
    <section ref={rootRef} id={id} className={`cx ${open ? 'cx-open' : ''} ${className}`}>
      <h3 className="cx-heading">
        {(() => {
          const titleBlock = (
            <span className="cx-title">
              <span className="cx-title-text">{title}</span>
              {hint && !(hintClamp && open) && <span className={`cx-hint ${hintClamp ? 'cx-hint-clamp' : ''}`}>{hint}</span>}
            </span>
          );
          const chevron = (
            <svg className="cx-chevron" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <path d="M5 7.5l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          );
          return (
            <span className="cx-headrow">
              {locked ? (
                <span className="cx-head cx-head-static">
                  {titleBlock}
                  {badge && <span className="cx-badge">{badge}</span>}
                </span>
              ) : (
                <button type="button" className="cx-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}>
                  {titleBlock}
                  {badge && <span className="cx-badge">{badge}</span>}
                  {chevron}
                </button>
              )}
              {action && <span className="cx-action">{action}</span>}
            </span>
          );
        })()}
      </h3>
      <div id={bodyId} className="cx-body" hidden={!open}>
        {everOpened.current && children}
      </div>
    </section>
  );
}

// The settings pages' standard section: a top-level collapsible with the
// long explanation INSIDE (it used to sit under every title and, on a phone,
// pushed the actual controls a screen down), plus an optional short hint in
// the header.
export function SettingsSection({
  title,
  hint,
  help,
  badge,
  id,
  defaultOpen,
  children,
}: {
  title: ReactNode;
  hint?: ReactNode;
  help?: ReactNode;
  badge?: ReactNode;
  id?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible title={title} hint={hint} badge={badge} id={id} defaultOpen={defaultOpen}>
      {help && <p className="mb-4 text-sm text-slate-500">{help}</p>}
      {children}
    </Collapsible>
  );
}
