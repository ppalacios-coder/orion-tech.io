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

Drawings are in meters, with X east and Y north, around a whole-meter GTM point (ESRI:103598) given in `README.txt`.
The rectangle follows the rotation of the map. Each side can be 20 m to 3 km.

## How it works

- `site-export.js`: panel and drawing. `export.js`: builds the files. `context.js`: OpenStreetMap vector tiles. `terrain.js`: elevation and contours. `satellite.js`: Esri World Imagery, cut to the rectangle. `glb.js`: textured ground. `models.js`: PXP and UFM models. `projection.js`: GTM. `dxf.js`: DXF writer.
- The data is read from the same tile servers as the map, not from the screen, so the zoom, the base style and the layers switched on do not change the result. The exception is the PXP and UFM models, which are exported only while their switch is on.
- `dxf-template.js` is an empty drawing with the layers, generated with ezdxf.
- `vendor/geo-tools.min.js` is an esbuild bundle of `@mapbox/vector-tile` 3.0.0, `pbf` 5.2.1, `earcut` 3.3.0, `polygon-clipping` 0.15.7 and `fflate` 0.8.4.

## Limits

- Terrain is SRTM, about 30 m between measurements. It is for context, not a survey.
- The tiles give 5 m to every building with no mapped height, so 5 m buildings go on the layer `BUILDING-3D-HEIGHT-ASSUMED`.
- Streets are center lines. There are no curbs, lots or property boundaries in the data.
- The satellite image is a static map image from Esri. Internal work and client presentations are allowed with the credit; [other uses need Esri's permission](https://doc.esri.com/en/arcgis-online/latest/reference/static-maps.html). At most 4096 pixels per side.
