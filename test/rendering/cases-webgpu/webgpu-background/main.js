// synced from openlayers webgpu-renderer (5a9c7111c4) test/rendering/cases/webgpu-background
import Feature from 'ol/Feature.js';
import Map from 'ol/Map.js';
import View from 'ol/View.js';
import Polygon from 'ol/geom/Polygon.js';
import TileLayer from 'ol/layer/Tile.js';
import VectorLayer from '../../vectorLayer.ts';
import VectorSource from 'ol/source/Vector.js';
import XYZ from 'ol/source/XYZ.js';

if (false) {
  render({
    skip: true,
    message: 'WebGPU is not available',
  });
} else {
  // Tiles on the left half only, so the tile layer's background shows on the
  // right. The vector layer shares the canvas and paints second, so its
  // background has to be composited over the tiles rather than cleared.
  const tiles = new TileLayer({
    extent: [-20037508.34, -20037508.34, 0, 20037508.34],
    background: 'rgba(255, 200, 0, 0.8)',
    source: new XYZ({
      url: '/data/tiles/satellite/{z}/{x}/{y}.jpg',
      transition: 0,
    }),
  });

  const half = 5e6;
  const vector = new VectorLayer({
    background: 'rgba(0, 0, 255, 0.5)',
    source: new VectorSource({
      features: [
        new Feature(
          new Polygon([
            [
              [-half, -half],
              [half, -half],
              [half, half],
              [-half, half],
              [-half, -half],
            ],
          ]),
        ),
      ],
    }),
    style: {
      'fill-color': '#fff',
    },
  });

  const map = new Map({
    pixelRatio: 1,
    layers: [tiles, vector],
    target: 'map',
    view: new View({
      center: [0, 0],
      zoom: 1,
    }),
  });

  map.on('rendercomplete', function onComplete() {
    map.un('rendercomplete', onComplete);
    render({
      tolerance: 0.01,
      message: 'Backgrounds of WebGPU layers sharing a canvas are composited',
    });
  });
}
