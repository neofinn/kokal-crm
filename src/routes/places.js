// Place and time zone lookups. Public, so first-run setup can use them before anyone signs in.
import { searchPlaces, zoneList } from '../places.js';

let zones;
export function placeRoutes(router) {
  router.get('/places', (req, res) => res.json(searchPlaces(String(req.query.q || '').slice(0, 80), 8)));
  router.get('/zones', (req, res) => { res.set('Cache-Control', 'public, max-age=86400'); res.json(zones ||= zoneList()); });
  return router;
}
