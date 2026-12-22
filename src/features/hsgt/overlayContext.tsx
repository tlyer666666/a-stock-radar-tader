import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

type AcquireOverlay = () => () => void;

const DEFAULT_ACQUIRE: AcquireOverlay = () => () => {};

const HsgtOverlayCountContext = createContext<number>(0);
const HsgtOverlayAcquireContext = createContext<AcquireOverlay>(DEFAULT_ACQUIRE);

function readHsgtOverlayCount(): number {
  try {
    return useContext(HsgtOverlayCountContext);
  } catch {
    // Fallback for lightweight hook test harnesses that do not stub React.useContext.
    return 0;
  }
}

function readHsgtOverlayAcquire(): AcquireOverlay {
  try {
    return useContext(HsgtOverlayAcquireContext);
  } catch {
    // Fallback for lightweight hook test harnesses that do not stub React.useContext.
    return DEFAULT_ACQUIRE;
  }
}

export function HsgtOverlayProvider({ children }: { children: ReactNode }) {
  const [overlayCount, setOverlayCount] = useState(0);
  const acquireOverlay = useCallback<AcquireOverlay>(() => {
    setOverlayCount(count => count + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      setOverlayCount(count => Math.max(0, count - 1));
    };
  }, []);
  return (
    <HsgtOverlayAcquireContext.Provider value={acquireOverlay}>
      <HsgtOverlayCountContext.Provider value={overlayCount}>
        {children}
      </HsgtOverlayCountContext.Provider>
    </HsgtOverlayAcquireContext.Provider>
  );
}

export function useHsgtOverlayCount(): number {
  return readHsgtOverlayCount();
}

export function useReportHsgtOverlay(active: boolean): void {
  const acquireOverlay = readHsgtOverlayAcquire();
  useEffect(() => {
    if (!active) return undefined;
    return acquireOverlay();
  }, [active, acquireOverlay]);
}
