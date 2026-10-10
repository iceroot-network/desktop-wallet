import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, Check } from "lucide-react";
import "./flow.css";

export type FlowStep = { id: string; title: string; summary?: ReactNode };
export type FlowProps = {
  /**
   * The prefix of the flow's element ids, for content that refers to them: the current step's
   * heading has the id `${id}-${step.id}`. Without it the flow makes its own.
   */
  id?: string;
  title: string;
  steps: FlowStep[];
  current: number;
  onStep?: (index: number) => void;
  onExit?: () => void;
  exitLabel?: string;
  children: ReactNode;
  outcome?: "success" | "error" | "neutral";
};

// Keep the outgoing page visible just long enough to see it fold into its step.
// Inert content cannot be focused, submitted, or announced during that motion.
function PaneContent({ active, children }: { active: boolean; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const saved = useRef<ReactNode>(null);
  const savedWidth = useRef(0);
  const wasActive = useRef(false);
  const [leaving, setLeaving] = useState(false);

  useLayoutEffect(() => {
    if (active) {
      saved.current = children;
      savedWidth.current = body.current?.getBoundingClientRect().width ?? 0;
      wasActive.current = true;
      setLeaving(false);
      return;
    }
    if (!wasActive.current) return;
    wasActive.current = false;
    setLeaving(true);
    const timeout = window.setTimeout(() => {
      saved.current = null;
      setLeaving(false);
    }, 440);
    return () => window.clearTimeout(timeout);
  }, [active, children]);

  if (!active && !leaving) return null;
  return <div
    ref={body}
    className={`flow-panel-content${active ? " is-entering" : " is-leaving"}`}
    inert={!active}
    aria-hidden={!active || undefined}
    style={!active && savedWidth.current ? { width: savedWidth.current } : undefined}
  >{active ? children : saved.current}</div>;
}

/** A page that folds into its place in a short, visible sequence. */
export function Flow({ id: givenId, title, steps, current, onStep, onExit, exitLabel = "Cancel", children, outcome }: FlowProps) {
  const madeId = useId();
  const id = givenId ?? madeId;
  const heading = useRef<HTMLHeadingElement>(null);
  const activeIndex = Math.min(Math.max(current, 0), Math.max(steps.length - 1, 0));
  const lastStep = activeIndex === steps.length - 1;

  useEffect(() => {
    // Focus the page heading, without trapping focus or scrolling the app.
    const frame = window.requestAnimationFrame(() => {
      heading.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeIndex]);

  if (!steps.length) return null;
  return <section className={`flow${lastStep && outcome ? ` flow-outcome-${outcome}` : ""}`} aria-labelledby={`${id}-title`}>
    <header className="flow-topline">
      <div>
        <span className="flow-count">Step {activeIndex + 1} <span>of {steps.length}</span></span>
        <h1 id={`${id}-title`}>{title}</h1>
      </div>
      {onExit && <button type="button" className="flow-exit" onClick={onExit}><ArrowLeft size={15} />{exitLabel}</button>}
    </header>

    <nav className="flow-mobile-progress" aria-label={`${title} steps`}>
      <ol>{steps.map((step, index) => {
        const previous = index < activeIndex;
        const active = index === activeIndex;
        return <li key={step.id} className={`${previous ? "is-complete" : ""} ${active ? "is-current" : ""}`}>
          <button type="button" disabled={!previous || !onStep} onClick={() => onStep?.(index)} aria-current={active ? "step" : undefined} aria-label={`${previous && onStep ? "Return to " : ""}step ${index + 1}: ${step.title}`}>
            <span className="flow-step-number">{index + 1}</span><span>{step.title}</span>
          </button>
        </li>;
      })}</ol>
    </nav>

    <div className="flow-stage">
      {steps.map((step, index) => {
        const previous = index < activeIndex;
        const active = index === activeIndex;
        const canReturn = previous && Boolean(onStep);
        const label = <>
          <span className="flow-pane-badge"><span>{String(index + 1).padStart(2, "0")}</span>{previous && <Check size={11} aria-hidden="true" />}</span>
          <span className="flow-pane-name">{step.title}</span>
          {previous && step.summary && <span className="flow-pane-summary">{step.summary}</span>}
          {canReturn && <span className="flow-return">Edit step <ArrowUpRight size={13} aria-hidden="true" /></span>}
        </>;
        return <section
          key={step.id}
          className={`flow-panel ${active ? "is-current" : previous ? "is-complete" : "is-upcoming"}`}
          style={{ "--flow-grow": active ? 6.5 : previous ? 1.45 : .85 } as CSSProperties}
          aria-labelledby={`${id}-${step.id}`}
          aria-current={active ? "step" : undefined}
        >
          {active ? <div className="flow-panel-heading">
            <span className="flow-pane-badge" aria-hidden="true"><span>{String(index + 1).padStart(2, "0")}</span></span>
            <h2 id={`${id}-${step.id}`} ref={heading} tabIndex={-1}>{step.title}</h2>
          </div> : canReturn ? <button type="button" id={`${id}-${step.id}`} className="flow-folded-step" onClick={() => onStep?.(index)} aria-label={`Return to step ${index + 1}: ${step.title}`}>{label}</button>
            : <div id={`${id}-${step.id}`} className="flow-folded-step">{label}</div>}
          <PaneContent active={active}>{active ? children : null}</PaneContent>
        </section>;
      })}
    </div>
    <span className="flow-announcement" aria-live="polite" aria-atomic="true">Step {activeIndex + 1} of {steps.length}: {steps[activeIndex].title}</span>
  </section>;
}
