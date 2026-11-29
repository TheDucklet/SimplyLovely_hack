import { useEffect, useState } from 'react';
import { message } from '../src/format';

export function useResource<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{ load: typeof load; value?: T; error?: Error }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setResult({ load, value });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setResult({ load, error: cause instanceof Error ? cause : new Error(message(cause)) });
      });
    return () => controller.abort();
  }, [load, attempt]);
  const current = result?.load === load ? result : undefined;
  return {
    value: current?.value,
    error: current?.error,
    retry: () => {
      setResult(undefined);
      setAttempt((value) => value + 1);
    },
  };
}
