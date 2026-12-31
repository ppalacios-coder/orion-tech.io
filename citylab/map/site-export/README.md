# Export site

Adds an "Export site" panel to the CityLab map. Draw a rectangle (or type its width and depth) and download a ZIP with:

| File | Contents |
| --- | --- |
| `site_3d.dxf` | Terrain mesh, contours, linework laid on the terrain, 3D buildings, and any PXP or UFM models that are switched on |
| `site_2d.dxf` | The same linework, flat, with street names and contour heights |
| `terrain_points.csv` | X,Y,Z ground points for a Revit toposolid |
| `terrain_satellite.glb` | Optional: the ground with the satellite image already on it |
| `satellite.jpg`, `satellite.jgw` | Optional: the image alone, cut to the rectangle, and its position |
| `README.txt` | Coordinates, contents, accuracy and credits of that export |

Drawings are in meters, with X east and Y north, around a whole-meter GTM point (ESRI:103598) given in `README.txt`, which also says how to place them in UTM 15N (EPSG:32615).
The rectangle follows the rotation of the map. Each side can be 20 m to 3 km.

## Marked lot

"Mark a lot" picks one lot of the city's map. The export then has it whole and closed on the layer `LOT-SELECTED`, in both drawings, and still on `LOT` with the others. `README.txt` gives its area, its POT zone and the source of that zone. The city publishes no zone data by lot that this tool can read, so the zone comes from [Umbral's map](https://www.umbralgt.com/mapa-pot), read live for that one lot and never stored here. That map is private, states no license and leaves out PLOTs, so the export always calls the zone unofficial. It can be changed by hand. That map has gaps (about 4 in 10 lots in a sample of 12 map tiles, December 2026). The zone is `unknown` when it has no answer or has more than one zone on the lot.

Other programs read these files (ORION reads the drawings, the terrain points and `README.txt`). Add layers, columns and lines if needed, but do not rename the existing ones.

## How it works

- `site-export.js`: panel and drawing. `export.js`: builds the files. `context.js`: OpenStreetMap vector tiles. `city.js`: lots, blocks, curbs, medians and buildings from the city's maps. `buildings.js`: picks one outline and height per building from both. `pot.js`: POT zone of the marked lot. `tiles.js`: reads vector tiles and joins the shapes that a tile edge cuts. `shapes.js`: polygon helpers. `terrain.js`: elevation and contours. `satellite.js`: Esri World Imagery, cut to the rectangle. `glb.js`: textured ground. `models.js`: PXP and UFM models. `projection.js`: GTM. `dxf.js`: DXF writer.
- The data is read from the same tile servers as the map, not from the screen, so the zoom, the base style and the layers switched on do not change the result. The exception is the PXP and UFM models, which are exported only while their switch is on.
- `dxf-template.js` is an empty drawing with the layers, generated with ezdxf.
- `vendor/pmtiles.min.js` is an esbuild bundle of `pmtiles` 4.5.0.
- `vendor/geo-tools.min.js` is an esbuild bundle of `@mapbox/vector-tile` 3.0.0, `pbf` 5.2.1, `earcut` 3.3.0, `polygon-clipping` 0.15.7 and `fflate` 0.8.4.

## Limits

- Terrain is SRTM, about 30 m between measurements. It is for context, not a survey.
- Lots, blocks, medians and buildings (`MapaBaseDatosAbiertosV1`) and curbs (`MAPA_BASE_2021`) come from the public web maps of the Dirección de Información Geográfica Municipal (DIGM), Municipalidad de Guatemala. They cover that municipality only, state no license, and are not a legal boundary. Without them the export uses OpenStreetMap alone and says so.
- The city's map counts 1, 2 and 3 floors, taken as 3 m each. From 4 floors it gives a range, so those buildings use the OpenStreetMap height if there is one, or go on the layer `BUILDING-3D-HEIGHT-ESTIMATED`.
- The OpenStreetMap tiles give 5 m to every building with no mapped height, so 5 m buildings go on the layer `BUILDING-3D-HEIGHT-ASSUMED`.
- The `ROAD` layers are center lines. Curves are short straight segments.
- A dense 3 km site makes a 3D drawing of about 300 MB.
- The satellite image is a static map image from Esri. Internal work and client presentations are allowed with the credit; [other uses need Esri's permission](https://doc.esri.com/en/arcgis-online/latest/reference/static-maps.html). At most 4096 pixels per side.
