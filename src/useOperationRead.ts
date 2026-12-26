import { useEffect, useMemo, useRef, useState } from "react";
import { errorText } from "./network";

export function useOperationRead<T>(read: (stopped: () => boolean) => Promise<T>, fallback: string, revision?: bigint, options?: { discardOnError: boolean; resetOnChange?: boolean }) {
  const discardOnError = options?.discardOnError;
  // A display tied to a particular account or page cannot reuse the previous selection's result.
  // A new block alone keeps the selection and coalesces with the read already in progress.
  const scope = useMemo(() => options?.resetOnChange ? Symbol() : null, [read, fallback, options?.resetOnChange]);
  const [delivered, setDelivered] = useState<symbol | null>(null);
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let current = true;
    let running = false;
    let again = false;
    // Show the first answer even if several blocks arrived while it was on the way.
    refresh.current = async () => {
      if (running) { again = true; return; }
      running = true;
      do {
        again = false;
        try {
          const next = await read(() => !current);
          if (!current) return;
          setDelivered(scope);
          setValue(next);
          setError("");
        } catch (reason) {
          if (!current) return;
          setDelivered(scope);
          if (discardOnError || scope !== null) setValue(null);
          setError(errorText(reason, fallback));
        }
      } while (again);
      running = false;
    };
    return () => { current = false; };
  }, [read, fallback, attempt, discardOnError, scope]);
  useEffect(() => { refresh.current(); }, [read, fallback, attempt, revision, discardOnError, scope]);
  const current = delivered === scope;
  return { value: current ? value : null, error: current ? error : "", retry: () => { setError(""); setAttempt(count => count + 1); } };
}
