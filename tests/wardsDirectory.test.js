import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHAMA_DISTRICT, CHAMA_DISTRICT_LANDMARKS, CHAMA_SETTLEMENTS, CHAMA_WARDS,
  CONSTITUENCIES, LOCATION_CATEGORIES, locationsToCsv, parseLocationsCsv, wardByName,
} from "../src/lib/chamaDirectory.js";
import { classifyJourney, searchDirectory } from "../src/lib/locations.js";

const NORTHERN = ["Nkhanakha", "Luangwa", "Mazonde", "Chisunga", "Muchinga", "Mwalala", "Ndunda", "Mbazi", "Manthepa", "Kalinkhu", "Kaozi", "Kamphemba", "Mphalusenga"];
const SOUTHERN = ["Bazimu", "Lupamazi", "Mabinga", "Chibungwe", "Chilubaluba", "Lumezi", "Chipala", "Lunzi", "Vilimukulu", "Chilenje", "Mapamba"];

test("all 24 Chama District wards are registered with the IDP constituency split", () => {
  assert.equal(CHAMA_WARDS.length, 24);
  const north = CHAMA_WARDS.filter((w) => w.constituencyId === "chama-north");
  const south = CHAMA_WARDS.filter((w) => w.constituencyId === "chama-south");
  assert.equal(north.length, 13);
  assert.equal(south.length, 11);
  for (const name of NORTHERN) {
    assert.ok(wardByName(CHAMA_WARDS, name), `${name} (owner spelling) must resolve to a registered ward`);
  }
  for (const name of SOUTHERN) {
    assert.ok(wardByName(CHAMA_WARDS, name), `${name} must resolve to a registered ward`);
  }
  const ids = new Set(CHAMA_WARDS.map((w) => w.id));
  assert.equal(ids.size, 24, "no duplicate ward ids");
  const names = new Set(CHAMA_WARDS.map((w) => w.name));
  assert.equal(names.size, 24, "no duplicate ward names");
});

const hasCoords = (row) => row.lat != null && row.lng != null && Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lng));

test("ward records are administrative only: no coordinates, so they can never become destination pins", () => {
  for (const ward of CHAMA_WARDS) {
    assert.equal(ward.scope, "administrative");
    assert.equal(ward.category, "ward");
    assert.equal(ward.lat, null);
    assert.equal(ward.lng, null);
    assert.match(ward.source, /IDP|Integrated Development Plan/, `${ward.name} cites its source`);
  }
});

test("every registered ward and settlement has a real source; verified settlements have coordinates", () => {
  for (const settlement of CHAMA_SETTLEMENTS) {
    assert.ok(settlement.source, `${settlement.name} must record where it came from`);
    if (settlement.verificationStatus === "verified") {
      assert.equal(hasCoords(settlement), true, `${settlement.name} verified from map data needs coordinates`);
      assert.ok(settlement.osmId, `${settlement.name} keeps its source id`);
    } else {
      // A candidate that could not be verified carries NO coordinates — never invented.
      assert.equal(settlement.lat, null, `${settlement.name} unverified candidates must not carry invented coordinates`);
      assert.equal(settlement.lng, null, `${settlement.name} unverified candidates must not carry invented coordinates`);
    }
  }
});

test("owner candidate names are all registered — verified with a pin, or honestly pending", () => {
  const expected = ["Chifunda", "Chikumbi", "Chimphamba", "Chisondi", "Chitimbe", "Lambwe", "Longa", "Luchenga", "Mabinga", "Manga", "Nyongo", "Buli", "Chibale", "Chikwa", "Chilubanama", "Chimpamba", "Kambombo", "Kanyelele", "Tembwe", "Kasangani", "Kamphemba", "Kalinkhu"];
  for (const name of expected) {
    const ward = wardByName(CHAMA_WARDS, name);
    const settlement = CHAMA_SETTLEMENTS.find((s) => s.name === name || (s.aliases || []).includes(name));
    assert.ok(ward || settlement, `${name} must be registered as a ward or a settlement`);
  }
});

test("constituencies record the Chama Central situation honestly", () => {
  const names = CONSTITUENCIES.map((c) => c.id);
  assert.deepEqual(names.sort(), ["chama-central", "chama-north", "chama-south"]);
  const central = CONSTITUENCIES.find((c) => c.id === "chama-central");
  assert.equal(central.assignmentStatus, "pending_official_boundaries", "Chama Central ward boundaries are flagged as pending official publication");
  const district = CHAMA_DISTRICT;
  assert.equal(district.province, "Eastern Province", "the district returned to Eastern Province in 2021 (IDP 2025)");
});

test("CSV export round-trips through the import parser without inventing data", () => {
  const rows = [...CHAMA_WARDS.slice(0, 3), ...CHAMA_SETTLEMENTS.slice(0, 3)];
  const csv = locationsToCsv(rows);
  const parsed = parseLocationsCsv(csv, { wards: CHAMA_WARDS });
  assert.deepEqual(parsed.errors, [], "a valid export imports cleanly");
  assert.equal(parsed.rows.length, rows.length);
  for (const row of parsed.rows) {
    const original = rows.find((r) => r.id === row.id || r.name === row.name);
    assert.equal(row.name, original.name);
    assert.equal(row.lat, hasCoords(original) ? Number(original.lat) : null, "coordinates survive exactly, or stay empty");
    assert.equal(row.lng, hasCoords(original) ? Number(original.lng) : null);
  }
});

test("the import parser refuses invalid coordinates instead of guessing", () => {
  const bad = "name,scope,lat,lng\nGhost Village,district,not-a-number,32.5\nMissing Name,district,-11.2,32.5\nHalf Pinned,district,-11.2,\n";
  const parsed = parseLocationsCsv(bad);
  assert.ok(parsed.errors.length >= 2, "invalid coordinates and missing names are reported");
  assert.ok(parsed.rows.every((r) => r.name), "no nameless row is imported");
  const empty = parseLocationsCsv("");
  assert.ok(empty.errors.length >= 1);
});

test("ward search resolves alternative spellings", () => {
  assert.equal(wardByName(CHAMA_WARDS, "Nkhanakha")?.name, "Nkhankha");
  assert.equal(wardByName(CHAMA_WARDS, "Mphalusenga")?.name, "Mphalausenga");
  assert.equal(wardByName(CHAMA_WARDS, "Kalinkhu Ward")?.name, "Kalinkhu");
  assert.equal(wardByName(CHAMA_WARDS, "Nowhere"), null);
});

test("location categories cover the directory needs", () => {
  for (const category of ["district", "constituency", "ward", "town", "village", "settlement", "trading_centre", "market", "school", "hospital", "bus_station", "landmark", "road_junction"]) {
    assert.ok(LOCATION_CATEGORIES.includes(category), `${category} category is available`);
  }
});

/** Build an in-memory directory for the pure search/classification functions. */
function fakeDirectory() {
  const chamaBoma = { id: "chama-boma-town-centre", name: "Chama Boma Town Centre", scope: "local", category: "town_centre", lat: -11.2163888, lng: 33.1586173, active: true, district: "Chama District" };
  const hospital = { id: "chama-district-hospital", name: "Chama District Hospital", scope: "local", category: "hospital", lat: -11.2270129, lng: 33.1746802, active: true, district: "Chama District" };
  const matumbo = { id: "matumbo", name: "Matumbo Town", scope: "inter_town", category: "destination_town", lat: -10.9561586, lng: 32.0340567, active: true, district: "Shiwa District" };
  const chifunda = { id: "settlement-chifunda", name: "Chifunda", scope: "district", category: "village", lat: -11.876738, lng: 32.566777, active: true, wardId: null, district: "Chama District" };
  const kambomboClinic = { id: "landmark-kambombo-rural-health-centre", name: "Kambombo Rural Health Centre", scope: "district", category: "clinic", lat: -11.085337, lng: 33.096103, active: true, wardId: null, district: "Chama District" };
  const ward = { id: "ward-lumezi", name: "Lumezi", scope: "administrative", category: "ward", lat: null, lng: null, active: true, constituencyName: "Chama South", aliases: [] };
  const candidate = { id: "settlement-kasangani", name: "Kasangani", scope: "district", category: "village", lat: null, lng: null, active: true, verificationStatus: "candidate" };
  const places = [chamaBoma, hospital, matumbo, chifunda, kambomboClinic, ward, candidate];
  return {
    places,
    wards: [ward],
    districtPlaces: places.filter((p) => p.scope === "district"),
    routes: [
      { id: "chama-boma-matumbo", name: "Chama Boma ↔ Matumbo", originPlaceId: "chama-boma-town-centre", destinationPlaceId: "matumbo", pricingConfigId: "chama_matumbo", active: true },
      { id: "route-chifunda", name: "Chama Boma ↔ Chifunda", originPlaceId: "chama-boma-town-centre", destinationPlaceId: "settlement-chifunda", pricingConfigId: "chama_local_villages", active: true },
    ],
    routeStatus: [],
    service_areas: [{ id: "chama-boma", scope: "town_centre", lat: -11.2163888, lng: 33.1586173, radiusKm: 4, active: true }],
  };
}

test("directory search finds wards, villages and landmarks without mixing wards into destinations", () => {
  const directory = fakeDirectory();
  const wards = searchDirectory("Lumezi", directory);
  assert.equal(wards.administrative.length, 1, "a ward search returns the ward record");
  assert.equal(wards.local.length, 0);
  const village = searchDirectory("chifunda", directory);
  assert.equal(village.district.length, 1);
  assert.equal(village.district[0].name, "Chifunda");
  const clinic = searchDirectory("health centre", directory);
  assert.ok(clinic.district.some((p) => p.id === "landmark-kambombo-rural-health-centre"), "landmarks are searchable");
  const constituency = searchDirectory("Chama South", directory);
  assert.ok(constituency.administrative.some((p) => p.id === "ward-lumezi"), "a constituency search finds its wards");
});

test("a journey between two places joined by a configured route classifies onto that route", () => {
  const directory = fakeDirectory();
  const journey = classifyJourney({ lat: -11.2163888, lng: 33.1586173 }, { lat: -11.876738, lng: 32.566777 }, directory);
  assert.equal(journey.kind, "inter_town");
  assert.equal(journey.routeId, "route-chifunda");
  assert.equal(journey.pricingConfigId, "chama_local_villages");
  const reverse = classifyJourney({ lat: -11.876738, lng: 32.566777 }, { lat: -11.2163888, lng: 33.1586173 }, directory);
  assert.equal(reverse.routeId, "route-chifunda", "the configured route works in both directions");
});

test("a district place with no configured route is refused honestly, naming the place", () => {
  const directory = fakeDirectory();
  const journey = classifyJourney({ lat: -11.2163888, lng: 33.1586173 }, { lat: -11.085337, lng: 33.096103 }, directory);
  assert.equal(journey.kind, "unsupported");
  assert.match(journey.reason, /Kambombo Rural Health Centre/, "the reason names the un-served place");
});

test("local Chama Boma journeys still classify as local (no regression)", () => {
  const directory = fakeDirectory();
  const journey = classifyJourney({ lat: -11.2164, lng: 33.1586 }, { lat: -11.2270129, lng: 33.1746802 }, directory);
  assert.equal(journey.kind, "local");
  assert.equal(journey.pricingConfigId, "local_chama_boma");
});

test("candidate settlements without coordinates are never offered as selectable pins", () => {
  const directory = fakeDirectory();
  const predictions = searchDirectory("Kasangani", directory);
  assert.equal(predictions.district.length, 1);
  assert.equal(predictions.district[0].lat != null && Number.isFinite(Number(predictions.district[0].lat)), false, "no invented coordinates");
});
