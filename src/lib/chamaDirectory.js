/**
 * Chama District administrative and settlement directory.
 *
 * Pure data + pure helpers (no Firebase, no browser APIs) so the same module
 * runs in the app and in node tests.
 *
 * Sources and honesty rules:
 *  - The 24 wards, their constituencies, areas and populations come from the
 *    Chama District Integrated Development Plan 2025 published by Chama Town
 *    Council (chamacouncil.gov.zm). Ward spellings follow the IDP; common
 *    alternative spellings are kept as aliases so passenger search finds them.
 *  - Ward records are ADMINISTRATIVE areas. They are never loaded as
 *    passenger destinations and never carry an invented centre point.
 *  - Settlement coordinates come only from identified public geographic
 *    sources (OSM via its public search service, retrieved 2026-12-29), with
 *    the source id kept on the record. A candidate that could not be verified
 *    in a public source has NO coordinates — an administrator captures the
 *    pin on the map in Admin → Locations & routes before it can be used.
 *  - Constituency situation: the National Assembly of Zambia and October 2026
 *    council reporting show Chama District with THREE constituencies —
 *    Chama North, Chama South and the newly created Chama Central. The 2025
 *    IDP still documents the two-constituency 13 + 11 ward split, and no
 *    official publication of the ward boundaries under Chama Central was
 *    available at the time of writing, so the IDP assignment is kept as the
 *    baseline and flagged for reassignment by an administrator.
 */

export const CHAMA_DISTRICT = {
  name: "Chama District",
  province: "Eastern Province",
  country: "ZM",
  // The IDP records that the district moved back to Eastern Province in 2021.
  provinceNote: "Chama District was realigned to Muchinga Province in 2012 and returned to Eastern Province in 2021 (Chama District IDP 2025).",
  source: "Chama District Integrated Development Plan 2025, Chama Town Council",
  sourceUrl: "https://www.chamacouncil.gov.zm/wp-content/uploads/2025/02/CHAMA-DISTRICT-INTEGRATED-DEVELOPMENT-PLAN-28_02_2025.pdf",
};

export const CONSTITUENCIES = [
  {
    id: "chama-north",
    name: "Chama North",
    wardCount: 13,
    active: true,
    source: "Chama District IDP 2025; National Assembly of Zambia constituency list",
    assignmentStatus: "confirmed",
  },
  {
    id: "chama-south",
    name: "Chama South",
    wardCount: 11,
    active: true,
    source: "Chama District IDP 2025; National Assembly of Zambia constituency list",
    assignmentStatus: "confirmed",
  },
  {
    id: "chama-central",
    name: "Chama Central",
    wardCount: null,
    active: true,
    // Created after the delimitation the council proposed; MPs for all three
    // constituencies were sworn in on 13 October 2026. Ward boundaries under
    // the new constituency are not yet published in an official source.
    assignmentStatus: "pending_official_boundaries",
    source: "National Assembly of Zambia constituency list; Chama Town Council delimitation notice; MPs sworn in 13 Oct 2026",
    note: "Newly created third constituency. Ward reassignments must be confirmed from an official delimitation publication before this record is finalised.",
  },
];

const IDP_SOURCE = "Chama District IDP 2025 (Chama Town Council), ward schedule";
const IDP_URL = CHAMA_DISTRICT.sourceUrl;

const ward = (name, constituency, { aliases = [], areaSqKm = null, population = null } = {}) => ({
  id: `ward-${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/^-|-$/g, "")}`,
  name,
  aliases,
  constituencyId: constituency,
  constituencyName: constituency === "chama-north" ? "Chama North" : "Chama South",
  category: "ward",
  scope: "administrative",
  district: CHAMA_DISTRICT.name,
  province: CHAMA_DISTRICT.province,
  country: CHAMA_DISTRICT.country,
  areaSqKm,
  population,
  // Administrative areas never get an invented centre point. An administrator
  // may attach a representative centre later, but it is never a destination pin.
  lat: null,
  lng: null,
  active: true,
  verificationStatus: "registered",
  source: IDP_SOURCE,
  sourceUrl: IDP_URL,
  localNames: aliases,
});

/** The 24 wards of Chama District (IDP 2025: 13 in Chama North, 11 in Chama South). */
export const CHAMA_WARDS = [
  ward("Nkhankha", "chama-north", { aliases: ["Nkhanakha"], areaSqKm: 773.8, population: 9884 }),
  ward("Luangwa", "chama-north", { areaSqKm: 1042.2, population: 3947 }),
  ward("Mazonde", "chama-north", { areaSqKm: 1154.7, population: 1755 }),
  ward("Chisunga", "chama-north", { areaSqKm: 1555.5, population: 4686 }),
  ward("Muchinga", "chama-north", { areaSqKm: 3497.5, population: 5156 }),
  ward("Mwalala", "chama-north", { areaSqKm: 832.8, population: 7719 }),
  ward("Ndunda", "chama-north", { areaSqKm: 265.2, population: 2386 }),
  ward("Mbazi", "chama-north", { areaSqKm: 175.3, population: 5932 }),
  ward("Manthepa", "chama-north", { areaSqKm: 151.4, population: 2033 }),
  ward("Kalinkhu", "chama-north", { aliases: ["Kalinku"], areaSqKm: 406.2, population: 7280 }),
  ward("Kaozi", "chama-north", { areaSqKm: 184.8, population: 8908 }),
  ward("Kamphemba", "chama-north", { areaSqKm: 72.1, population: 17392 }),
  ward("Mphalausenga", "chama-north", { aliases: ["Mphalusenga"], areaSqKm: 712.2, population: 6703 }),
  ward("Bazimu", "chama-south", { areaSqKm: 149.8, population: 4499 }),
  ward("Lupamazi", "chama-south", { areaSqKm: 88.7, population: 2507 }),
  ward("Mabinga", "chama-south", { areaSqKm: 459.8, population: 8218 }),
  ward("Chibungwe", "chama-south", { areaSqKm: 503.7, population: 3541 }),
  ward("Chilubaluba", "chama-south", { areaSqKm: 319.2, population: 3376 }),
  ward("Lumezi", "chama-south", { areaSqKm: 492.6, population: 6503 }),
  ward("Chipala", "chama-south", { areaSqKm: 1124, population: 1591 }),
  ward("Lunzi", "chama-south", { areaSqKm: 695.8, population: 9789 }),
  ward("Vilimukulu", "chama-south", { areaSqKm: 1128.4, population: 6079 }),
  ward("Chilenje", "chama-south", { areaSqKm: 893.4, population: 6453 }),
  ward("Mapamba", "chama-south", { areaSqKm: 690.8, population: 4447 }),
];

const OSM_SOURCE = "OSM place data via public search (retrieved 2026-12-29)";

const settlement = (name, osmId, lat, lng, { aliases = [], category = "village", note = "", extra = {} } = {}) => ({
  id: `settlement-${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/^-|-$/g, "")}`,
  name,
  aliases,
  category,
  scope: "district",
  district: CHAMA_DISTRICT.name,
  province: CHAMA_DISTRICT.province,
  country: CHAMA_DISTRICT.country,
  // Verified from the public map data only; an administrator confirms the
  // final pin (Admin → Locations & routes) before it is published broadly.
  lat,
  lng,
  osmId,
  source: `${OSM_SOURCE}${osmId ? `, ${osmId}` : ""}`,
  sourceUrl: osmId ? `https://www.openstreetmap.org/${osmId}` : "",
  wardId: null, // Ward membership is never guessed; an administrator assigns it.
  localNames: aliases,
  active: true,
  verificationStatus: "verified",
  pinConfirmedByOwner: false,
  ...(note ? { note } : {}),
  ...extra,
});

/** A candidate that public map data could not verify yet: NO coordinates. */
const candidate = (name, { aliases = [], category = "village", note = "" } = {}) => ({
  id: `settlement-${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/^-|-$/g, "")}`,
  name,
  aliases,
  category,
  scope: "district",
  district: CHAMA_DISTRICT.name,
  province: CHAMA_DISTRICT.province,
  country: CHAMA_DISTRICT.country,
  lat: null,
  lng: null,
  osmId: null,
  source: "Owner-supplied candidate name; not found in public map data",
  sourceUrl: "",
  wardId: null,
  localNames: aliases,
  active: true,
  verificationStatus: "candidate",
  note: note || "Pin not yet captured. An administrator selects the position on the map; coordinates are saved automatically.",
  pinConfirmedByOwner: false,
});

/**
 * Chama District settlements. Verified village pins come from OSM place data
 * (place=village nodes inside Chama District). Kalinkhu ward takes its name
 * from the Kalinkhu area; the OSM "Kalinkhu Village" node sits just inside
 * neighbouring Chasefu District, so it is recorded as an alias of the ward and
 * the existing verified Kalinku place record, never as a new district pin.
 */
export const CHAMA_SETTLEMENTS = [
  settlement("Chifunda", "node/3472724374", -11.876738, 32.566777, {
    aliases: ["Chifunda Village"],
    note: "Also mapped: Chifunda Aerodrome (OSM way 423804865, RD105) and a residential settlement area.",
  }),
  settlement("Chikumbi", "node/5533369835", -12.1005588, 32.3833025),
  settlement("Chisondi", "node/2700562240", -11.2734626, 33.1098146),
  settlement("Lambwe", "node/5533369836", -12.1217933, 32.414114),
  settlement("Longa", "node/9101452518", -11.7114756, 32.8026607),
  settlement("Luchenga", "node/9101452517", -11.6658495, 32.7906839, { aliases: ["Luchenga Village"] }),
  settlement("Mabinga", "node/9100546617", -11.3657058, 32.8811649, {
    note: "Village sharing its name with the Mabinga ward (Chama South). The ward and the village are separate records.",
  }),
  settlement("Nyongo", "node/5533369834", -12.0914116, 32.3730613),
  settlement("Buli", "node/12222513430", -11.349912, 33.0844604),
  settlement("Chibale", "node/12229385460", -10.4948415, 32.7898556),
  settlement("Chikwa", "node/12222509137", -11.6814705, 32.7720234),
  settlement("Chilubanama", "node/12229155001", -10.6849362, 32.3688446),
  settlement("Chimpamba", "node/9101452017", -11.5253962, 32.7959931),
  settlement("Kambombo", "node/11675733506", -11.0851513, 33.0985247, {
    note: "Also mapped nearby: Kambombo Rural Health Centre (OSM node 9969322351).",
  }),
  settlement("Kanyelele", "node/11815830116", -10.7479776, 33.4835821),
  settlement("Tembwe", "node/4217422540", -11.3593749, 32.8885428),
  settlement("Manga", "node/9101452519", -11.7736106, 32.8481299),
  // Candidates from the owner's list that public map data could not verify.
  candidate("Chimphamba"),
  candidate("Chitimbe"),
  candidate("Kasangani"),
];

/**
 * Verified district landmarks found during the same research pass. These are
 * real passenger-useful points, distinct from the settlements above.
 */
export const CHAMA_DISTRICT_LANDMARKS = [
  {
    id: "landmark-kambombo-rural-health-centre",
    placeId: "settlement-kambombo",
    name: "Kambombo Rural Health Centre",
    category: "clinic",
    scope: "district",
    district: CHAMA_DISTRICT.name,
    province: CHAMA_DISTRICT.province,
    country: CHAMA_DISTRICT.country,
    lat: -11.085337,
    lng: 33.096103,
    osmId: "node/9969322351",
    source: `${OSM_SOURCE}, node/9969322351`,
    sourceUrl: "https://www.openstreetmap.org/node/9969322351",
    wardId: null,
    localNames: ["Kambombo Clinic", "Kambombo Health Centre"],
    active: true,
    verificationStatus: "verified",
    pinConfirmedByOwner: false,
  },
  {
    id: "landmark-chifunda-aerodrome",
    placeId: "settlement-chifunda",
    name: "Chifunda Aerodrome",
    category: "aerodrome",
    scope: "district",
    district: CHAMA_DISTRICT.name,
    province: CHAMA_DISTRICT.province,
    country: CHAMA_DISTRICT.country,
    lat: -11.8849187,
    lng: 32.5686379,
    osmId: "way/423804865",
    source: `${OSM_SOURCE}, way/423804865 (aeroway=aerodrome, RD105)`,
    sourceUrl: "https://www.openstreetmap.org/way/423804865",
    wardId: null,
    localNames: ["Chifunda Airstrip"],
    active: true,
    verificationStatus: "verified",
    pinConfirmedByOwner: false,
  },
];

/** Ward id for a ward name or alias (normalised). */
export const wardByName = (wards, name) => {
  const q = String(name || "").toLowerCase().trim();
  if (!q) return null;
  return (wards || []).find((w) => w.name.toLowerCase() === q
    || (w.aliases || []).some((a) => a.toLowerCase() === q)
    || `${w.name.toLowerCase()} ward` === q) || null;
};

export const wardById = (wards, id) => (wards || []).find((w) => w.id === id) || null;
export const constituencyById = (id) => CONSTITUENCIES.find((c) => c.id === id) || null;

/** Location categories used across the directory (admin form + validation). */
export const LOCATION_CATEGORIES = [
  "district", "constituency", "ward", "town", "town_centre", "village", "settlement",
  "trading_centre", "market", "school", "hospital", "clinic", "bus_station", "council",
  "government_office", "aerodrome", "landmark", "road_junction", "business",
  "public_service", "residential", "destination_town",
];

const CSV_COLUMNS = ["id", "name", "category", "scope", "constituency", "wardId", "district", "province", "lat", "lng", "aliases", "source", "sourceUrl", "verificationStatus", "active", "osmId"];

const csvCell = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;

/** Export directory rows (wards, settlements, landmarks, places) as CSV. */
export function locationsToCsv(rows) {
  const lines = [CSV_COLUMNS.join(",")];
  for (const row of rows || []) {
    lines.push([
      row.id, row.name, row.category || "", row.scope || "",
      row.constituencyName || constituencyById(row.constituencyId)?.name || "",
      row.wardId || "", row.district || "", row.province || "",
      row.lat ?? "", row.lng ?? "",
      (row.localNames || row.aliases || []).join("; "),
      row.source || "", row.sourceUrl || "", row.verificationStatus || "",
      row.active === false ? "false" : "true", row.osmId || "",
    ].map(csvCell).join(","));
  }
  return lines.join("\n");
}

function parseCsvLine(line) {
  const cells = [];
  let current = "", inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') {
        if (line[i + 1] === '"') { current += '"'; i += 1; }
        else inQuotes = false;
      } else current += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { cells.push(current); current = ""; }
    else current += c;
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

const toNumber = (value) => {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
};

const slug = (prefix, value) => `${prefix}-${String(value || "").toLowerCase().replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/^-|-$/g, "")}`;

/**
 * Parse an imported locations CSV (the same shape locationsToCsv writes).
 * Returns { rows, errors }. Rows are validated: a name is required, a scope
 * must be known, coordinates must be finite numbers or empty (never invented).
 */
export function parseLocationsCsv(text, { wards = [] } = {}) {
  const errors = [], rows = [];
  const lines = String(text || "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { rows, errors: ["The file is empty."] };
  const header = parseCsvLine(lines[0]).map((h) => h.toLowerCase());
  const idx = (name) => header.indexOf(name);
  const need = ["name"];
  for (const column of need) if (idx(column) < 0) errors.push(`Missing required column: ${column}`);
  if (errors.length) return { rows, errors };
  for (let i = 1; i < lines.length; i += 1) {
    const cells = parseCsvLine(lines[i]);
    const at = (name) => (idx(name) >= 0 ? cells[idx(name)] || "" : "");
    const name = at("name");
    if (!name) { errors.push(`Line ${i + 1}: a name is required.`); continue; }
    const lat = toNumber(at("lat")), lng = toNumber(at("lng"));
    if (Number.isNaN(lat) || Number.isNaN(lng)) { errors.push(`Line ${i + 1}: latitude/longitude must be numbers or blank.`); continue; }
    if ((lat != null) !== (lng != null)) { errors.push(`Line ${i + 1}: provide both latitude and longitude, or neither.`); continue; }
    const scopeRaw = (at("scope") || "district").toLowerCase();
    const scope = ["local", "inter_town", "district", "administrative"].includes(scopeRaw) ? scopeRaw : "district";
    const category = (at("category") || "village").toLowerCase();
    const wardRef = wardByName(wards, at("wardId")) || wardById(wards, at("wardId"));
    const constituencyName = at("constituency");
    const constituency = CONSTITUENCIES.find((c) => c.name.toLowerCase() === constituencyName.toLowerCase());
    rows.push({
      id: at("id") || slug(scope === "administrative" ? "ward" : "settlement", name),
      name,
      category: LOCATION_CATEGORIES.includes(category) ? category : "village",
      scope,
      lat, lng,
      wardId: wardRef?.id || (at("wardId") && scope === "district" ? at("wardId") : null),
      constituencyId: constituency?.id || wardRef?.constituencyId || null,
      constituencyName: constituency?.name || wardRef?.constituencyName || "",
      district: at("district") || CHAMA_DISTRICT.name,
      province: at("province") || CHAMA_DISTRICT.province,
      country: CHAMA_DISTRICT.country,
      localNames: at("aliases") ? at("aliases").split(";").map((a) => a.trim()).filter(Boolean) : [],
      source: at("source") || "Imported by an administrator",
      sourceUrl: at("sourceUrl") || "",
      osmId: at("osmId") || null,
      verificationStatus: ["registered", "candidate", "pending", "under_review", "verified", "deactivated"].includes(at("verificationStatus")) ? at("verificationStatus") : "pending",
      active: at("active").toLowerCase() !== "false",
    });
  }
  return { rows, errors };
}
