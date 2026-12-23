import { lazy, Suspense, useEffect, useRef, useState } from "react";

const MapViewInner = lazy(() => import("./MapViewInner"));

/**
 * Gate for the real map: Leaflet (or Google Maps) and its tiles are only
 * downloaded once the map is about to scroll into view. The rest of the page
 * renders immediately — important on slow connections — and the placeholder
 * reserves the exact height so nothing shifts when the map mounts.
 */
export default function MapView(props) {
  const { height = 340 } = props;
  const slotRef = useRef(null);
  const [show, setShow] = useState(false);

  useEffect(() => {
    const element = slotRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setShow(true);
      return undefined;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setShow(true);
        observer.disconnect();
      }
    }, { rootMargin: "240px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  if (!show) {
    return <div ref={slotRef} className="map-placeholder" style={{ height }} role="status">Map will load as you scroll…</div>;
  }
  return (
    <Suspense fallback={<div className="map-placeholder" style={{ height }} role="status">Loading map…</div>}>
      <MapViewInner {...props} />
    </Suspense>
  );
}
