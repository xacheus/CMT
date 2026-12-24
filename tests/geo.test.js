import { test } from "node:test";
import assert from "node:assert/strict";
import { CHAMA_TOWN, DEFAULT_SERVICE_AREA, directionsUrl, distanceToChamaKm, haversineKm, isInZambia, isNearChama, nominatimViewbox } from "../src/lib/geo.js";

test("Chama town uses the verified OpenStreetMap town-node coordinates", () => {
  // OSM node 2700186407 "Chama, Chama District, Eastern Province, Zambia";
  // GeoNames town point is -11.21303, 33.15210 (within 700 m).
  assert.deepEqual({ lat: CHAMA_TOWN.lat, lng: CHAMA_TOWN.lng }, { lat: -11.2163888, lng: 33.1586173 });
  assert.equal(isInZambia(CHAMA_TOWN), true);
  assert.equal(distanceToChamaKm(CHAMA_TOWN), 0);
});

test("the old wrong centre (-11.8333, 31.9167) is far from Chama town and must not return", () => {
  const oldWrongCentre = { lat: -11.8333, lng: 31.9167 };
  assert.ok(haversineKm(CHAMA_TOWN, oldWrongCentre) > 100, "old centre must stay >100 km from the real town");
  assert.equal(isNearChama(oldWrongCentre), false);
  assert.equal(DEFAULT_SERVICE_AREA.lat, CHAMA_TOWN.lat);
  assert.equal(DEFAULT_SERVICE_AREA.lng, CHAMA_TOWN.lng);
});

test("service-area helpers behave sensibly", () => {
  assert.equal(isNearChama({ lat: CHAMA_TOWN.lat + 0.05, lng: CHAMA_TOWN.lng }), true, "~5.5 km north is inside");
  assert.equal(isNearChama({ lat: -12.8, lng: 28.2 }), false, "Lusaka direction is outside the launch area");
  assert.equal(isInZambia({ lat: 0, lng: 0 }), false);
  const [minLng, maxLat, maxLng, minLat] = nominatimViewbox().split(",").map(Number);
  assert.ok(Math.abs((minLng + maxLng) / 2 - CHAMA_TOWN.lng) < 1e-9, "viewbox is centred on Chama town longitude");
  assert.ok(Math.abs((minLat + maxLat) / 2 - CHAMA_TOWN.lat) < 1e-9, "viewbox is centred on Chama town latitude");
});

test("directions links carry destination coordinates and omit an unknown origin", () => {
  const link = directionsUrl(null, { lat: -11.3, lng: 33.2 });
  assert.match(link, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1/);
  assert.match(link, /destination=-11\.3%2C33\.2/);
  assert.doesNotMatch(link, /origin=/);
  const withOrigin = directionsUrl({ lat: -11.2, lng: 33.1 }, { lat: -11.3, lng: 33.2 }, { mode: "bicycling" });
  assert.match(withOrigin, /origin=-11\.2%2C33\.1/);
  assert.match(withOrigin, /travelmode=bicycling/);
  assert.equal(directionsUrl(null, null), "");
});
