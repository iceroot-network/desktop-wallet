import { useEffect, useState } from "react";
import { errorText } from "./network";

export function useOperationRead<T>(read: () => Promise<T>, fallback: string, revision?: bigint) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void read().then(next => {
      if (!current) return;
      setValue(next);
      setError("");
    }, reason => {
      if (current) setError(errorText(reason, fallback));
    });
    return () => { current = false; };
  }, [read, fallback, revision, attempt]);
  return { value, error, retry: () => { setError(""); setAttempt(count => count + 1); } };
}
