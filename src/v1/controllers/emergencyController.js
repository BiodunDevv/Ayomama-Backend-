import axios from "axios";
import { sendProblem, sendSuccess } from "../../utils/problem.js";
import { normalizePhone } from "../services/emergencyContacts.js";

// Public Overpass mirrors, tried in order. Results are cached ~1 km / 10 min so a panicked user
// hammering the button doesn't get us rate-limited, and a stale answer beats no answer when every mirror is down.
const MIRRORS = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const TTL_MS = 10 * 60_000;
const STALE_MAX_MS = 24 * 3600_000;
const cache = new Map();

let fetchOverpass = async (query) => {
  let lastError;
  for (const url of MIRRORS) {
    try {
      return (await axios.post(url, `data=${encodeURIComponent(query)}`, { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 12000 })).data;
    } catch (error) { lastError = error; }
  }
  throw lastError;
};
export function setHospitalFetcher(fn) { fetchOverpass = fn; cache.clear(); } // tests only

const rad = (d) => (d * Math.PI) / 180;
export function distanceKm(lat1, lon1, lat2, lon2) { // haversine
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

function shape(elements, latitude, longitude) {
  const seen = new Set();
  const items = [];
  for (const e of elements || []) {
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    if (typeof lat !== "number" || typeof lng !== "number") continue; // no location, cannot give directions
    const name = e.tags?.name?.trim();
    const key = `${name || ""}|${lat.toFixed(3)}|${lng.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rawPhone = e.tags?.phone || e.tags?.["contact:phone"] || "";
    items.push({
      id: `${e.type}-${e.id}`, name: name || "Unnamed health facility",
      address: [e.tags?.["addr:housenumber"], e.tags?.["addr:street"], e.tags?.["addr:city"]].filter(Boolean).join(" ") || "Address unavailable",
      latitude: lat, longitude: lng, phone: normalizePhone(rawPhone) || String(rawPhone).split(";")[0].trim(),
      distanceKm: Number(distanceKm(latitude, longitude, lat, lng).toFixed(2)), category: e.tags?.amenity || "hospital",
    });
  }
  return items.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 10);
}

export async function listNearbyHospitals(req, res) {
  const { latitude, longitude, radiusKm } = req.validated.query;
  const key = `${latitude.toFixed(2)}:${longitude.toFixed(2)}:${radiusKm}`;
  const hit = cache.get(key);
  const meta = (extra) => ({ source: "openstreetmap", radiusKm, ...extra });
  if (hit && Date.now() - hit.at < TTL_MS) return sendSuccess(res, { message: "Nearby hospitals loaded successfully.", data: hit.items, meta: meta({ cached: true }) });

  const around = `(around:${Math.round(radiusKm * 1000)},${latitude},${longitude})`;
  const query = `[out:json][timeout:20];(node["amenity"~"^(hospital|clinic)$"]${around};way["amenity"~"^(hospital|clinic)$"]${around};relation["amenity"~"^(hospital|clinic)$"]${around};);out center tags;`;
  try {
    const items = shape((await fetchOverpass(query))?.elements, latitude, longitude);
    cache.set(key, { at: Date.now(), items });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return sendSuccess(res, { message: items.length ? "Nearby hospitals loaded successfully." : "No hospitals found nearby.", data: items, meta: meta({ cached: false }) });
  } catch (_error) {
    if (hit && Date.now() - hit.at < STALE_MAX_MS) {
      return sendSuccess(res, { message: "Showing saved results; live lookup is unavailable.", data: hit.items, meta: meta({ cached: true, stale: true }) });
    }
    return sendProblem(res, req, { type: "/problems/server-error", title: "Hospital lookup unavailable", status: 503, detail: "Nearby hospitals could not be loaded right now. Call emergency services if this is urgent.", errors: [{ field: "location", code: "lookup_unavailable" }] });
  }
}
