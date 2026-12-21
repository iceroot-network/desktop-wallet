import { useEffect, useRef, useState } from "react";
import { errorText } from "./network";

export function useOperationRead<T>(read: (stopped: () => boolean) => Promise<T>, fallback: string, revision?: bigint, options?: { discardOnError: boolean }) {
  const discardOnError = options?.discardOnError;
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
          setValue(next);
          setError("");
        } catch (reason) {
          if (!current) return;
          if (discardOnError) setValue(null);
          setError(errorText(reason, fallback));
        }
      } while (again);
      running = false;
    };
    return () => { current = false; };
  }, [read, fallback, attempt, discardOnError]);
  useEffect(() => { refresh.current(); }, [read, fallback, attempt, revision, discardOnError]);
  return { value, error, retry: () => { setError(""); setAttempt(count => count + 1); } };
}
