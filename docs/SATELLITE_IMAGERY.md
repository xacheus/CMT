# CMT satellite imagery

CMT keeps **MapLibre GL** as the renderer and keeps the existing
OpenFreeMap / OpenMapTiles **road** style. Satellite is an additional
**raster image layer** under that same map, so there is exactly one map
component and one set of markers, routes and controls.

| Mode | What is drawn |
| --- | --- |
| Map | OpenFreeMap vector tiles (OpenStreetMap data): roads, road names, settlements, buildings, landmarks. Unchanged. |
| Satellite | Real satellite/aerial raster tiles only. |
| Hybrid | The same raster tiles with OpenStreetMap road lines, road names, settlement labels and boundaries on top (the style's fill/background layers are hidden so the imagery shows through). |

Nothing is a screenshot, a drawn "pretend" road, or a Google Maps image. The
imagery comes from a tile provider and the labels come from OpenStreetMap.

## Providers

### Default: Esri World Imagery
`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`

* Global aerial imagery, building-level detail in Zambia (Maxar and partners).
* Attribution is rendered on the map by MapLibre's attribution control:
  *Imagery © Esri, Vantor, Earthstar Geographics and the GIS User Community*
  (the wording the service itself returns).
* Verified: the public MapServer metadata (queried December 2026) reports a
  256 × 256 JPEG tile cache in Web Mercator with global coverage — the same
  tile scheme the app requests (z/y/x).
* **Licensing:** the public ArcGIS REST tile endpoint is intended for
  attributed use. Esri's terms require an Esri/ArcGIS licence for commercial
  production use. CMT therefore ships this as the working default (so the
  satellite view is real today) **and** surfaces the licence requirement to
  administrators. **Owner action:** confirm/obtain the Esri licence, or point
  `VITE_SATELLITE_TILES` at a provider CMT is licensed for. No paid key is
  secretly bundled and nothing in the browser pretends to be free imagery.

### Open option: Sentinel-2 cloudless (EOX)
`https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg`

* Copernicus Sentinel-2 mosaic published by EOX IT Services, CC BY 4.0 with
  attribution. Free to use with credit, but roughly 10 m resolution: a
  regional satellite view, not street level. Select it with
  `VITE_SATELLITE_PROVIDER=eox_sentinel2_cloudless`.

### Bring your own licensed provider
Set all four variables together (no code changes needed):

```
VITE_SATELLITE_TILES=https://…/{z}/{x}/{y}.jpg
VITE_SATELLITE_ATTRIBUTION=© Your Provider
VITE_SATELLITE_MAXZOOM=19
# VITE_SATELLITE_PROVIDER is ignored when VITE_SATELLITE_TILES is set
```

## Things CMT deliberately does not do
* No Google Maps satellite tiles (Google's terms do not allow MapLibre use).
* No static screenshots or synthetic imagery.
* No provider key in frontend code — raster tile URLs are public by nature;
  a provider that needs a secret key must be proxied server-side first.
