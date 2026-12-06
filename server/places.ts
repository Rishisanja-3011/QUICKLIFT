import { z } from 'zod';
import { cityPlaces, placeNameKey, type Place } from '../shared/rides.ts';

export const coordinates = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
export const placeSchema = z.object({
  id: z.string().trim().min(1).max(100), name: z.string().trim().min(1).max(150),
  label: z.string().trim().min(1).max(240), city: z.string().trim().max(100), point: coordinates,
  kind: z.enum(['area', 'point']),
});

export const localPlaces: Place[] = [...cityPlaces, {
  id: 'w1072217829', name: 'Maruti Solaris Mall', label: 'Maruti Solaris Mall, Anand, Gujarat', city: 'Anand',
  point: [72.9466962, 22.5414081], kind: 'point',
}, {
  id: 'w1340566550', name: 'CHARUSAT University', label: 'CHARUSAT University, Changa, Gujarat', city: 'Changa',
  point: [72.8201243, 22.6012136], kind: 'point',
}, {
  // OpenStreetMap node 317047338, also known as Anand Railway Station.
  id: 'n317047338', name: 'Anand Junction Railway Station', label: 'Anand Junction Railway Station, Anand, Gujarat', city: 'Anand',
  point: [72.96595, 22.56172], kind: 'point',
}];

const photonCollection = z.object({ features: z.array(z.object({
  geometry: z.object({ coordinates }), properties: z.record(z.string(), z.unknown()),
})) });

const clean = (value: unknown, limit: number) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

export async function findPlaces(query: string) {
  const normalized = placeNameKey(query);
  const tokens = normalized.split(/[\s,]+/).filter(Boolean);
  const local = localPlaces.filter(item => tokens.every(token => placeNameKey(item.label).includes(token)));
  try {
    const origin = process.env.PHOTON_URL || 'https://photon.komoot.io';
    const url = new URL('/api/', origin);
    const params = new URLSearchParams({ q: query, limit: '10', bbox: '67,6,98,37', lang: 'en' });
    const cityMatches = cityPlaces.flatMap(place => {
      const match = new RegExp(`(^|[\\s,])${placeNameKey(place.name)}(?=$|[\\s,])`, 'i').exec(normalized);
      return match ? [{ place, match }] : [];
    }).sort((a, b) => b.match.index - a.match.index);
    const location = cityMatches[0];
    if (location) {
      const { match, place } = location;
      const terms = (normalized.slice(0, match.index) + ' ' + normalized.slice(match.index + match[0].length))
        .replace(/^[\s,]+|[\s,]+$/g, '').trim();
      if (terms.length >= 3) {
        const [lon, lat] = place.point;
        params.set('q', terms);
        params.set('lat', String(lat));
        params.set('lon', String(lon));
        params.set('zoom', '12');
        params.set('bbox', [lon - .28, lat - .23, lon + .28, lat + .23].join(','));
      }
    }
    url.search = params.toString();
    const response = await fetch(url, { headers: { 'User-Agent': 'QuickLift/1.0 local ride planner' }, signal: AbortSignal.timeout(5500) });
    if (!response.ok) throw new Error('Place search request failed');
    const photon = photonCollection.parse(await response.json());
    const matches: Place[] = [...local];
    const seen = new Set(local.map(item => item.id));
    for (const { geometry, properties } of photon.features) {
      const country = clean(properties.countrycode, 2);
      if (country && country.toUpperCase() !== 'IN') continue;
      const type = clean(properties.osm_type, 1).toLowerCase();
      const id = `${type}${properties.osm_id}`;
      if (!/^[nwr]\d+$/.test(id) || seen.has(id)) continue;
      const name = clean(properties.name, 150) || [clean(properties.housenumber, 16), clean(properties.street, 100)].filter(Boolean).join(' ');
      if (!name) continue;
      const kind = ['city', 'town', 'village', 'municipality', 'locality'].includes(String(properties.type)) ? 'area' : 'point';
      const city = clean(properties.city, 100) || (kind === 'area' ? name.slice(0, 100) : clean(properties.district, 100));
      const label = [...new Set([name, city, clean(properties.state, 80)].filter(Boolean))].join(', ').slice(0, 240);
      if (kind === 'area' && matches.some(item => item.kind === 'area' && placeNameKey(item.name) === placeNameKey(name))) continue;
      matches.push({ id, name, label, city, point: geometry.coordinates, kind });
      seen.add(id);
    }
    return { places: matches.slice(0, 8), limited: false };
  } catch {
    return { places: local.slice(0, 8), limited: true };
  }
}
