import { useEffect, useMemo, useRef, useState } from "react";
import { errorText, retryAfterOf } from "./network";

export function useOperationRead<T>(read: (stopped: () => boolean) => Promise<T>, fallback: string, revision?: bigint,
  options?: { discardOnError: boolean; resetOnChange?: boolean; retryOnceAfterMs?: number; retryBlock?: bigint }) {
  const discardOnError = options?.discardOnError;
  const retryOnceAfterMs = options?.retryOnceAfterMs;
  // A display tied to a particular account or page cannot reuse the previous selection's result.
  // A new block alone keeps the selection and coalesces with the read already in progress.
  const scope = useMemo(() => options?.resetOnChange ? Symbol() : null, [read, fallback, options?.resetOnChange]);
  const [delivered, setDelivered] = useState<symbol | null>(null);
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const refresh = useRef<() => void>(() => {});
  const onBlock = useRef<() => void>(() => {});
  useEffect(() => {
    let current = true;
    let running = false;
    let again = false;
    let answered = false;
    let retried = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let afterBlock: (() => void) | undefined;
    onBlock.current = () => { afterBlock?.(); };
    // Show the first answer even if several blocks arrived while it was on the way.
    refresh.current = async () => {
      clearTimeout(timer);
      afterBlock = undefined;
      if (running) { again = true; return; }
      running = true;
      do {
        again = false;
        try {
          const next = await read(() => !current);
          if (!current) return;
          answered = true;
          setDelivered(scope);
          setValue(next);
          setError("");
        } catch (reason) {
          if (!current) return;
          setDelivered(scope);
          // Only a successful answer from this exact selection can survive a refresh error.
          if (discardOnError || (scope !== null && !answered)) setValue(null);
          setError(errorText(reason, fallback));
          // Retry a missed configuration once without requiring another block. After that,
          // wait for both a later block and the cooldown. Never poll a successful setting.
          if (retryOnceAfterMs && !again) {
            const wait = Math.max(retryOnceAfterMs, (retryAfterOf(reason) ?? 0) * 1000);
            const due = performance.now() + wait;
            const schedule = () => {
              afterBlock = undefined;
              timer = setTimeout(() => { if (current) refresh.current(); }, Math.max(0, Math.ceil(due - performance.now())));
            };
            if (retried) afterBlock = schedule;
            else schedule();
            retried = true;
          }
        }
      } while (again);
      running = false;
    };
    return () => { current = false; clearTimeout(timer); };
  }, [read, fallback, attempt, discardOnError, scope, retryOnceAfterMs]);
  useEffect(() => { refresh.current(); }, [read, fallback, attempt, revision, discardOnError, scope, retryOnceAfterMs]);
  useEffect(() => { if (options?.retryBlock !== undefined) onBlock.current(); }, [options?.retryBlock]);
  const current = delivered === scope;
  return { value: current ? value : null, error: current ? error : "", retry: () => { setError(""); setAttempt(count => count + 1); } };
}
