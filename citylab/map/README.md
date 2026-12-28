# CityLab map

The Guatemala City map shown on orion-tech.io/citylab/, with two extra switches for 3D buildings:
**PXP Architecture** and **UFM Academic**.

- `assets/`, `data/` and `index.html` are a copy of the built [orion_world](https://ppalacios-coder.github.io/orion_world/) app, taken on 2026-12-28. `index.html` has three additions: the page title, the `citylab-buildings` script and stylesheet, and the "CityLab buildings" block. Later changes to orion_world do not arrive here by themselves.
- `citylab-buildings.js` and `citylab-buildings.css` are the two layers.
- `buildings/pxp.json` and `buildings/ufm.json` list the buildings. Models go in `buildings/pxp/` and `buildings/ufm/`.
- `vendor/` holds three.js, bundled with esbuild from `three` 0.188.0.

## Adding a building

Add an entry to the collection's JSON file:

```json
{
  "buildings": [
    {
      "name": "Building name",
      "author": "Architect or student",
      "year": 2026,
      "status": "Built",
      "model": "pxp/building-name.glb",
      "location": [-90.5133, 14.6005],
      "origin": [0, 0, 0],
      "rotation": 0
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `name` | Shown in the map key and the tooltip. Required. |
| `author`, `year`, `status` | Optional tooltip lines. |
| `model` | GLB file, in meters, relative to this JSON file. |
| `location` | Longitude first, then latitude, of one known point. |
| `origin` | That same point in the model's own coordinates: meters east, north, up. Default `[0, 0, 0]`. |
| `rotation` | Degrees clockwise from true north to the model's north. Default 0. |
| `altitude` | Meters above the ground. Default 0. |
| `replaces` | Outline `[[lng, lat], ...]` of the OpenStreetMap buildings to hide. Default: the model's bounding rectangle. `false` hides nothing. |

For a simple volume, leave out `model` and give `footprint` (an outline like `replaces`) and `height` in meters.

Compress a model before adding it (Draco files are not read directly, this converts them):

```
npx @gltf-transform/cli optimize input.glb output.glb --compress meshopt --texture-compress webp
```

This repository is public: anyone can download a published model.
