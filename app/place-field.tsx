'use client';

import { useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import { MapPin } from 'lucide-react';
import { cityPlaces, type Place } from '../shared/rides';

export default function PlaceField({ label, value, onChange, icon, placeholder = 'Search a place or city' }: {
  label: string; value: Place | null; onChange: (value: Place | null) => void; icon?: ReactNode; placeholder?: string;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [lookup, setLookup] = useState<{ query: string; places: Place[]; limited: boolean } | null>(null);
  const text = (value?.label ?? query).trim();
  const open = focused && !value;
  const results = lookup?.query === text ? lookup : null;
  const shortcuts = text.length < 3 ? cityPlaces.filter(place => place.name.toLowerCase().startsWith(text.toLowerCase())).slice(0, 4) : [];
  const suggestions = results?.places ?? shortcuts;

  useEffect(() => {
    if (!open || text.length < 3) return;
    const request = new AbortController();
    const timeout = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/places?q=${encodeURIComponent(text)}`, { signal: request.signal });
        if (!response.ok) throw new Error('Place search unavailable');
        const data = await response.json() as { places: Place[]; limited: boolean };
        if (!request.signal.aborted) setLookup({ ...data, query: text });
      } catch {
        if (!request.signal.aborted) setLookup({ query: text, places: [], limited: true });
      }
    }, 280);
    return () => { window.clearTimeout(timeout); request.abort(); };
  }, [open, text]);

  function select(place: Place) {
    setQuery('');
    setFocused(false);
    setActive(-1);
    onChange(place);
  }

  return <div className="field place-field" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  }}>
    <label htmlFor={id}>{label}</label>
    <div className="field-control">{icon ?? <MapPin size={17} />}
      <input autoComplete="off" id={id} role="combobox" aria-autocomplete="list" aria-expanded={open}
        aria-controls={open ? `${id}-options` : undefined} aria-activedescendant={open && suggestions[active] ? `${id}-${active}` : undefined}
        maxLength={100} value={value?.label ?? query} placeholder={placeholder}
        onFocus={() => setFocused(true)} onChange={event => {
          setQuery(event.target.value); setActive(-1); setFocused(true);
          if (value) onChange(null);
        }} onKeyDown={event => {
          if (event.key === 'Escape') { setFocused(false); setActive(-1); return; }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault(); setFocused(true);
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            setActive(index => Math.max(0, Math.min(suggestions.length - 1, index + direction)));
          }
          if (open && event.key === 'Enter' && suggestions.length) {
            event.preventDefault(); select(suggestions[active] ?? suggestions[0]);
          }
        }} />
    </div>
    {open && <div className="place-menu">
      <div role="listbox" id={`${id}-options`} aria-label={`${label} suggestions`}>
        {suggestions.map((place, index) => <button type="button" id={`${id}-${index}`} role="option" aria-selected={active === index}
          tabIndex={-1} className="place-option" key={place.id} onMouseDown={event => event.preventDefault()} onClick={() => select(place)}>
          <MapPin size={16} /><span><strong>{place.name}</strong>{place.label !== place.name && <small>{place.label}</small>}</span>
        </button>)}
      </div>
      <div role="status" className="place-hint">{text.length < 3 ? 'Type at least 3 characters to find a specific place.' :
        !results ? 'Searching places…' : results.limited ? 'Online place search is unavailable. Local matches are shown when available.' :
        !suggestions.length ? 'No matches. Try adding the city to your search.' : ''}</div>
    </div>}
  </div>;
}
