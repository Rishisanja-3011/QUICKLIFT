'use client';

import { useEffect, useRef, useState } from 'react';
import type * as Leaflet from 'leaflet';
import type { Place, Route } from '../shared/rides';

const tileUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

export default function RideMap({ routes, selected, extraStops, onRouteSelect }: {
  routes: Route[]; selected: number; extraStops?: Place[]; onRouteSelect?: (index: number) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const overlay = useRef<Leaflet.LayerGroup | null>(null);
  const fitted = useRef<Route | null>(null);
  const select = useRef(onRouteSelect);
  const [engine, setEngine] = useState<typeof Leaflet | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => { select.current = onRouteSelect; }, [onRouteSelect]);

  useEffect(() => {
    let disposed = false;
    let resize: ResizeObserver | undefined;
    void import('leaflet').then(L => {
      if (disposed || !container.current) return;
      const view = L.map(container.current, { scrollWheelZoom: false, zoomSnap: .5 }).setView([22.6, 72.9], 8);
      map.current = view;
      overlay.current = L.layerGroup().addTo(view);
      let loadedTile = false;
      L.tileLayer(tileUrl, { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>' })
        .on('tileerror', () => { if (!loadedTile) setOffline(true); })
        .on('tileload', () => { loadedTile = true; setOffline(false); }).addTo(view);
      resize = new ResizeObserver(() => view.invalidateSize({ pan: false }));
      resize.observe(container.current);
      setEngine(L);
    }).catch(() => { if (!disposed) setOffline(true); });
    return () => { disposed = true; resize?.disconnect(); map.current?.remove(); map.current = null; overlay.current = null; };
  }, []);

  useEffect(() => {
    const view = map.current;
    const group = overlay.current;
    const route = routes[selected];
    if (!engine || !view || !group || !route) return;
    group.clearLayers();
    const ordered = routes.map((item, index) => ({ item, index })).sort((a, b) => Number(a.index === selected) - Number(b.index === selected));
    for (const { item, index } of ordered) {
      const active = index === selected;
      const line = engine.polyline(item.points.map(([lon, lat]) => [lat, lon]), {
        color: active ? '#0047ab' : '#647d9a', weight: active ? 6 : 5, opacity: active ? .95 : .7,
      }).addTo(group);
      if (!active) line.on('click', () => select.current?.(index));
    }
    const endpoints = route.stops?.length ? route.stops : [
      { name: route.from, point: route.points[0] }, { name: route.to, point: route.points[route.points.length - 1] },
    ];
    const stops = extraStops?.length ? [endpoints[0], ...extraStops, endpoints[endpoints.length - 1]] : endpoints;
    for (const [index, stop] of stops.entries()) {
      const [lon, lat] = stop.point;
      const symbol = document.createElement('span');
      symbol.textContent = index === 0 ? 'A' : index === stops.length - 1 ? 'B' : String(index);
      const label = document.createElement('span');
      label.textContent = stop.name;
      engine.marker([lat, lon], { title: stop.name, alt: stop.name,
        icon: engine.divIcon({ className: 'map-pin', html: symbol, iconSize: [27, 27], iconAnchor: [14, 14] }) })
        .bindTooltip(label, { direction: 'top', offset: [0, -11] }).addTo(group);
    }
    if (fitted.current !== route || extraStops?.some(stop => !view.getBounds().contains([stop.point[1], stop.point[0]]))) {
      fitted.current = route;
      const bounds = engine.latLngBounds([...route.points, ...stops.map(stop => stop.point)].map(([lon, lat]) => [lat, lon]));
      view.fitBounds(bounds, { padding: [28, 28], maxZoom: 15, animate: false });
    }
  }, [engine, routes, selected, extraStops]);

  return <div className="interactive-map">
    <div className="map-container" ref={container} aria-label="Interactive route map with zoom controls" />
    {offline && <p className="map-notice" role="status">Map labels could not load. The route and stop markers are still shown.</p>}
  </div>;
}
